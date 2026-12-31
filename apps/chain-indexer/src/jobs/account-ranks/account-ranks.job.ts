import { sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import type { HoldingGroup } from "@src/db/schema";
import { AccountBalances, AccountDistribution, AccountRanks, Accounts, Blocks, Delegations, UnbondingDelegations, Validators } from "@src/db/schema";
import { AKASH_ADDRESS_PREFIX } from "@src/genesis/genesis-address";
import { deriveModuleAddress } from "@src/pipeline/balance/module-address-registry";
import { readModulesUnderReplay } from "@src/pipeline/module-replay/replay-markers";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { LoggerService } from "@src/providers/logging.provider";

export const MAX_RANKED_ACCOUNTS = 10_000;

const DISTRIBUTION_ID = 1;
const RANKED_DENOM = "uakt";
const UAKT_PER_AKT = 1_000_000;
const GROUP_MINIMUMS = [0, 1, 10, 100, 1_000, 10_000, 100_000, 1_000_000].map(akt => String(akt * UAKT_PER_AKT));

/** The AKT in these two accounts is counted with the delegators it belongs to. */
const STAKING_POOL_ADDRESSES = ["bonded_tokens_pool", "not_bonded_tokens_pool"].map(name => deriveModuleAddress(name, AKASH_ADDRESS_PREFIX));

interface GroupRow extends Record<string, unknown> {
  height: string;
  time: Date | string;
  group_number: number;
  accounts: string;
  amount: string;
}

/**
 * Ranks the accounts by the AKT they hold: the balance from the ledger, plus the stake and the unbonding stake from the last staking snapshot, at the
 * validators' exchange rate. The ranks and the distribution come from one statement, so they always describe the same block.
 */
@singleton()
export class AccountRanksJob {
  readonly #db: ChainDatabase;
  readonly #logger: LoggerService;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(LoggerService) logger: LoggerService) {
    this.#db = db;
    this.#logger = logger;
    this.#logger.setContext("ACCOUNT_RANKS");
  }

  async run(maxRankedAccounts = MAX_RANKED_ACCOUNTS): Promise<void> {
    const outcome = await this.#db.transaction(async tx => {
      await tx.execute(sql`LOCK TABLE ${AccountBalances} IN ACCESS SHARE MODE`);
      await tx.execute(sql`LOCK TABLE ${AccountRanks} IN SHARE ROW EXCLUSIVE MODE`);
      if ((await readModulesUnderReplay(tx)).includes("balance")) return { event: "ACCOUNT_RANKS_SKIPPED_DURING_REPLAY" };

      const rows = await replaceRanks(tx, maxRankedAccounts);
      if (rows.length === 0) return { event: "ACCOUNT_RANKS_EMPTY" };

      const { height, time } = rows[0];
      const distribution = { id: DISTRIBUTION_ID, height: Number(height), time: new Date(time), groups: toHoldingGroups(rows) };
      await tx.insert(AccountDistribution).values(distribution).onConflictDoUpdate({ target: AccountDistribution.id, set: distribution });

      return { event: "ACCOUNT_RANKS_WRITTEN", height: distribution.height, accounts: distribution.groups.reduce((sum, { accounts }) => sum + accounts, 0) };
    });

    this.#logger.info(outcome);
  }
}

async function replaceRanks(tx: ChainTransaction, maxRankedAccounts: number): Promise<GroupRow[]> {
  await tx.delete(AccountRanks);
  return await tx.execute<GroupRow>(sql`
    WITH parts AS (
      SELECT ${AccountBalances.accountId} AS account_id, ${AccountBalances.amount} AS available, 0::numeric AS delegated, 0::numeric AS unbonding
      FROM ${AccountBalances}
      WHERE ${AccountBalances.denom} = ${RANKED_DENOM} AND ${AccountBalances.amount} > 0
        AND ${AccountBalances.accountId} NOT IN (SELECT ${Accounts.id} FROM ${Accounts} WHERE ${Accounts.address} IN (${sql.join(
          STAKING_POOL_ADDRESSES.map(address => sql`${address}`),
          sql`, `
        )}))
      UNION ALL
      SELECT ${Delegations.delegatorAccountId}, 0, trunc(${Delegations.shares} * ${Validators.tokens} / ${Validators.delegatorShares}), 0
      FROM ${Delegations}
      INNER JOIN ${Validators} ON ${Validators.operatorAddress} = ${Delegations.validatorOperatorAddress} AND ${Validators.delegatorShares} > 0
      UNION ALL
      SELECT ${UnbondingDelegations.delegatorAccountId}, 0, 0, ${UnbondingDelegations.balance}
      FROM ${UnbondingDelegations}
    ),
    holdings AS MATERIALIZED (
      SELECT account_id, sum(available) AS available, sum(delegated) AS delegated, sum(unbonding) AS unbonding, sum(available + delegated + unbonding) AS total
      FROM parts
      GROUP BY account_id
      HAVING sum(available + delegated + unbonding) > 0
    ),
    largest AS (
      SELECT * FROM holdings ORDER BY total DESC, account_id LIMIT ${maxRankedAccounts}
    ),
    ranked AS (
      INSERT INTO ${AccountRanks} (rank, account_id, available, delegated, unbonding, total)
      SELECT row_number() OVER (ORDER BY total DESC, account_id), account_id, available, delegated, unbonding, total FROM largest
    ),
    newest AS (
      SELECT ${Blocks.height} AS height, ${Blocks.datetime} AS time FROM ${Blocks} ORDER BY ${Blocks.height} DESC LIMIT 1
    )
    SELECT newest.height, newest.time, width_bucket(holdings.total, ${sql.raw(`ARRAY[${GROUP_MINIMUMS.join(", ")}]::numeric[]`)}) AS group_number,
           count(*) AS accounts, sum(holdings.total)::text AS amount
    FROM holdings CROSS JOIN newest
    GROUP BY newest.height, newest.time, group_number
  `);
}

function toHoldingGroups(rows: GroupRow[]): HoldingGroup[] {
  const rowByNumber = new Map(rows.map(row => [row.group_number, row]));

  return GROUP_MINIMUMS.map((minimum, index) => {
    const row = rowByNumber.get(index + 1);
    return { minimum, accounts: Number(row?.accounts ?? 0), amount: row?.amount ?? "0" };
  });
}
