import { sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Accounts, Delegations, UnbondingDelegations } from "@src/db/schema";
import { ChainStateReader } from "@src/jobs/explorer-check/chain-state-reader.service";
import type { CheckOutcome, ExplorerCheck } from "@src/jobs/explorer-check/explorer-check";
import { diffValues } from "@src/jobs/explorer-check/explorer-check";
import { readAtCheckpoint } from "@src/jobs/explorer-check/read-at-checkpoint";
import { mapWithConcurrency } from "@src/lib/map-with-concurrency/map-with-concurrency";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { AddressHoldingsService } from "@src/services/address-holdings/address-holdings.service";
import {
  decodeDelegatorDelegations,
  decodeDelegatorUnbonding,
  DELEGATOR_DELEGATIONS_PATH,
  DELEGATOR_UNBONDING_PATH,
  encodeDelegatorDelegationsRequest,
  encodeDelegatorUnbondingRequest
} from "@src/staking/delegator-query";
import { STAKING_SNAPSHOT_STREAM } from "@src/staking/staking-snapshot.service";

const LARGEST_DELEGATIONS = 25;
const RANDOM_DELEGATORS = 75;
const RANDOM_UNBONDING_DELEGATORS = 25;
const QUERY_CONCURRENCY = 5;

/** The stake an address page shows against the chain's at the height of the last staking snapshot: what is staked with whom, what it is worth, and what is on its way out. */
@singleton()
export class StakeCheck implements ExplorerCheck {
  readonly name = "stake";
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
    const index = await readAtCheckpoint(this.#db, { stream: STAKING_SNAPSHOT_STREAM, module: "staking" }, tx => this.#readSample(tx));
    if (index.status === "skipped") return index;

    const { height, rows } = index;
    const differences = await mapWithConcurrency(rows, QUERY_CONCURRENCY, async ({ address, delegations, unbondings }) =>
      diffValues(
        address,
        await this.#readChain(address, { height, signal }),
        stakeValues(
          delegations.map(({ validator, shares, amount }) => ({ validator: validator.operatorAddress, shares, amount })),
          unbondings.map(({ validator, creationHeight, balance }) => ({ validator: validator.operatorAddress, creationHeight, balance }))
        )
      )
    );

    return { status: "compared", height, compared: rows.length, differences: differences.flat() };
  }

  async #readChain(address: string, options: { height: number; signal: AbortSignal }) {
    const delegations = await this.#chain.readAll(
      DELEGATOR_DELEGATIONS_PATH,
      pageKey => encodeDelegatorDelegationsRequest(address, pageKey),
      decodeDelegatorDelegations,
      options
    );
    const unbondings = await this.#chain.readAll(
      DELEGATOR_UNBONDING_PATH,
      pageKey => encodeDelegatorUnbondingRequest(address, pageKey),
      decodeDelegatorUnbonding,
      options
    );
    return stakeValues(delegations, unbondings);
  }

  async #readSample(tx: ChainTransaction) {
    const sample = [];
    for (const address of await this.#pickAddresses(tx)) {
      sample.push({
        address,
        delegations: await this.#holdings.listDelegations(address, tx),
        unbondings: await this.#holdings.listUnbondings(address, tx)
      });
    }
    return sample;
  }

  async #pickAddresses(tx: ChainTransaction): Promise<string[]> {
    const rows = await tx.execute<{ address: string }>(sql`
      WITH picked AS (
        (SELECT ${Delegations.delegatorAccountId} AS id FROM ${Delegations} ORDER BY ${Delegations.shares} DESC LIMIT ${LARGEST_DELEGATIONS})
        UNION
        (SELECT id FROM (SELECT DISTINCT ${Delegations.delegatorAccountId} AS id FROM ${Delegations}) AS delegators ORDER BY random() LIMIT ${RANDOM_DELEGATORS})
        UNION
        (
          SELECT id
          FROM (SELECT DISTINCT ${UnbondingDelegations.delegatorAccountId} AS id FROM ${UnbondingDelegations}) AS leavers
          ORDER BY random()
          LIMIT ${RANDOM_UNBONDING_DELEGATORS}
        )
      )
      SELECT ${Accounts.address} AS address FROM ${Accounts} INNER JOIN picked ON picked.id = ${Accounts.id}
    `);

    return rows.map(({ address }) => address);
  }
}

function stakeValues(
  delegations: Array<{ validator: string; shares: string; amount: string | null }>,
  unbondings: Array<{ validator: string; creationHeight: number; balance: string }>
): Map<string, string> {
  return new Map([
    ...delegations.flatMap(
      ({ validator, shares, amount }): Array<[string, string]> => [
        [`shares ${validator}`, shares],
        [`staked ${validator}`, amount ?? "unknown"]
      ]
    ),
    ...unbondings.map(({ validator, creationHeight, balance }): [string, string] => [`unbonding ${validator} ${creationHeight}`, balance])
  ]);
}
