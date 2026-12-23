import { asc, eq, gt, lte, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { AccountDistribution, AccountRanks, Accounts } from "@src/db/schema";
import type { GetAccountDistributionResponse, ListAccountsQuery, ListAccountsResponse } from "@src/http-schemas/accounts.schema";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { NetworkInfoRepository } from "@src/services/network-info/network-info.repository";

const LARGEST_COUNTS = [10, 100, 1_000];

/** Who holds the AKT, as the `account-ranks` job last computed it; null before its first run. */
@singleton()
export class AccountRanksService {
  readonly #db: ChainDatabase;
  readonly #networkInfo: NetworkInfoRepository;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(NetworkInfoRepository) networkInfo: NetworkInfoRepository) {
    this.#db = db;
    this.#networkInfo = networkInfo;
  }

  async list({ limit, before }: ListAccountsQuery): Promise<ListAccountsResponse["data"] | null> {
    const [supply, snapshot] = await Promise.all([
      this.#findSupply(),
      this.#readSnapshot(async tx =>
        tx
          .select({
            rank: AccountRanks.rank,
            address: Accounts.address,
            isModuleAccount: Accounts.isModuleAccount,
            available: AccountRanks.available,
            delegated: AccountRanks.delegated,
            unbonding: AccountRanks.unbonding,
            total: AccountRanks.total
          })
          .from(AccountRanks)
          .innerJoin(Accounts, eq(Accounts.id, AccountRanks.accountId))
          .where(before === undefined ? undefined : gt(AccountRanks.rank, Number(before)))
          .orderBy(asc(AccountRanks.rank))
          .limit(limit + 1)
      )
    ]);
    if (!snapshot) return null;

    const { distribution, result: rows } = snapshot;
    const accounts = rows.slice(0, limit).map(row => ({ ...row, share: shareOf(row.total, supply) }));

    return {
      height: distribution.height,
      time: distribution.time.toISOString(),
      supply,
      accounts,
      nextCursor: rows.length > limit ? String(accounts[accounts.length - 1].rank) : null
    };
  }

  async getDistribution(): Promise<GetAccountDistributionResponse["data"] | null> {
    const [supply, snapshot] = await Promise.all([
      this.#findSupply(),
      this.#readSnapshot(async tx => {
        const amounts = Object.fromEntries(
          LARGEST_COUNTS.map(count => [count, sql<string>`COALESCE(sum(${AccountRanks.total}) FILTER (WHERE ${AccountRanks.rank} <= ${count}), 0)::text`])
        );
        const [row] = await tx
          .select(amounts)
          .from(AccountRanks)
          .where(lte(AccountRanks.rank, Math.max(...LARGEST_COUNTS)));
        return row;
      })
    ]);
    if (!snapshot) return null;

    const { distribution, result: amounts } = snapshot;

    return {
      height: distribution.height,
      time: distribution.time.toISOString(),
      supply,
      accounts: distribution.groups.reduce((sum, { accounts }) => sum + accounts, 0),
      groups: distribution.groups.map(group => ({ ...group, share: shareOf(group.amount, supply) })),
      largest: LARGEST_COUNTS.map(count => ({ accounts: count, amount: amounts[count], share: shareOf(amounts[count], supply) }))
    };
  }

  /** The job replaces the ranks and the distribution together, so both are read from one snapshot. */
  async #readSnapshot<T>(read: (tx: ChainTransaction) => Promise<T>) {
    return await this.#db.transaction(
      async tx => {
        const [distribution] = await tx.select().from(AccountDistribution);
        return distribution ? { distribution, result: await read(tx) } : null;
      },
      { isolationLevel: "repeatable read", accessMode: "read only" }
    );
  }

  async #findSupply(): Promise<string | null> {
    const info = await this.#networkInfo.findLatest();
    return info?.supply.find(({ denom }) => denom === info.bondDenom)?.amount ?? null;
  }
}

function shareOf(amount: string, supply: string | null): number | null {
  return Number(supply) > 0 ? Number(amount) / Number(supply) : null;
}
