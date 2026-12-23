import { sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { AccountBalances, Accounts, BalanceChanges } from "@src/db/schema";
import { ChainStateReader } from "@src/jobs/explorer-check/chain-state-reader.service";
import type { CheckOutcome, ExplorerCheck } from "@src/jobs/explorer-check/explorer-check";
import { diffValues } from "@src/jobs/explorer-check/explorer-check";
import { readAtCheckpoint } from "@src/jobs/explorer-check/read-at-checkpoint";
import { mapWithConcurrency } from "@src/lib/map-with-concurrency/map-with-concurrency";
import { UNTRACKED_ACCOUNT_ADDRESSES } from "@src/pipeline/balance/module-address-registry";
import { SYNC_STREAM } from "@src/pipeline/block-committer.service";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { ALL_BALANCES_PATH, decodeAllBalances, encodeAllBalancesRequest } from "@src/reconcile/bank-query";
import { AddressHoldingsService } from "@src/services/address-holdings/address-holdings.service";

const LARGEST_ACCOUNTS = 50;
const RECENTLY_CHANGED_ACCOUNTS = 100;
const RANDOM_ACCOUNTS = 100;
const RECENT_BLOCKS = 1_000;
const QUERY_CONCURRENCY = 5;

/** The balances an address page shows against the chain's, for the largest accounts, some that changed lately and some of any age. */
@singleton()
export class BalancesCheck implements ExplorerCheck {
  readonly name = "balances";
  readonly #db: ChainDatabase;
  readonly #chain: ChainStateReader;
  readonly #holdings: AddressHoldingsService;

  constructor(
    @inject(CHAIN_DB) db: ChainDatabase,
    @inject(ChainStateReader) chain: ChainStateReader,
    @inject(AddressHoldingsService) holdings: AddressHoldingsService
  ) {
    this.#db = db;
    this.#chain = chain;
    this.#holdings = holdings;
  }

  async run(signal: AbortSignal): Promise<CheckOutcome> {
    const index = await readAtCheckpoint(this.#db, { stream: SYNC_STREAM, module: "balance" }, (tx, height) => this.#readSample(tx, height));
    if (index.status === "skipped") return index;

    const { height, rows } = index;
    const differences = await mapWithConcurrency(rows, QUERY_CONCURRENCY, async ({ address, balances }) => {
      const onChain = decodeAllBalances(await this.#chain.read(ALL_BALANCES_PATH, encodeAllBalancesRequest(address), { height, signal }));
      return diffValues(
        address,
        new Map(onChain.map(({ denom, amount }) => [denom, amount.toString()])),
        new Map(balances.map(({ denom, amount }) => [denom, amount]))
      );
    });

    return { status: "compared", height, compared: rows.length, differences: differences.flat() };
  }

  async #readSample(tx: ChainTransaction, height: number) {
    const sample = [];
    for (const address of await this.#pickAddresses(tx, height)) {
      sample.push({ address, balances: await this.#holdings.listBalances(address, tx) });
    }
    return sample;
  }

  async #pickAddresses(tx: ChainTransaction, height: number): Promise<string[]> {
    const rows = await tx.execute<{ address: string }>(sql`
      WITH picked AS (
        (SELECT ${AccountBalances.accountId} AS id FROM ${AccountBalances} WHERE ${AccountBalances.denom} = 'uakt' ORDER BY ${AccountBalances.amount} DESC LIMIT ${LARGEST_ACCOUNTS})
        UNION
        (
          SELECT id
          FROM (SELECT DISTINCT ${BalanceChanges.accountId} AS id FROM ${BalanceChanges} WHERE ${BalanceChanges.height} > ${height - RECENT_BLOCKS}) AS recent
          ORDER BY random()
          LIMIT ${RECENTLY_CHANGED_ACCOUNTS}
        )
        UNION
        SELECT 1 + floor(random() * (SELECT max(${Accounts.id}) FROM ${Accounts}))::int FROM generate_series(1, ${RANDOM_ACCOUNTS}::int)
      )
      SELECT ${Accounts.address} AS address FROM ${Accounts} INNER JOIN picked ON picked.id = ${Accounts.id}
    `);

    return rows.map(({ address }) => address).filter(address => !UNTRACKED_ACCOUNT_ADDRESSES.has(address));
  }
}
