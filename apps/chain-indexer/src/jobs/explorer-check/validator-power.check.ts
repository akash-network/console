import { asc, desc, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Blocks, ValidatorPowerDays } from "@src/db/schema";
import { ChainStateReader } from "@src/jobs/explorer-check/chain-state-reader.service";
import type { CheckOutcome, ExplorerCheck } from "@src/jobs/explorer-check/explorer-check";
import { diffValues } from "@src/jobs/explorer-check/explorer-check";
import { readAtCheckpoint } from "@src/jobs/explorer-check/read-at-checkpoint";
import { SYNC_STREAM } from "@src/pipeline/block-committer.service";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { decodeValidators, encodeValidatorsRequest, VALIDATORS_PATH } from "@src/staking/staking-query";

/** A validator has one voting power per whole token bonded to it. */
const TOKENS_PER_POWER = 1_000_000n;

/** The active validators and the voting power of each, added up here from every change since the first block, against what is bonded on the chain. */
@singleton()
export class ValidatorPowerCheck implements ExplorerCheck {
  readonly name = "validator-power";
  readonly #db: ChainDatabase;
  readonly #chain: ChainStateReader;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(ChainStateReader) chain: ChainStateReader) {
    this.#db = db;
    this.#chain = chain;
  }

  async run(signal: AbortSignal): Promise<CheckOutcome> {
    const index = await readAtCheckpoint(this.#db, { stream: SYNC_STREAM, module: "staking" }, tx => this.#readPowers(tx));
    if (index.status === "skipped") return index;

    const { height, rows: powers } = index;
    if (!powers) return { status: "skipped", reason: "incomplete-history" };

    const validators = await this.#chain.readAll(VALIDATORS_PATH, encodeValidatorsRequest, decodeValidators, { height, signal });
    const bonded = validators
      .filter(({ status }) => status === "bonded")
      .map(({ hexAddress, operatorAddress, tokens }): [string, string] => [hexAddress ?? operatorAddress, String(BigInt(tokens) / TOKENS_PER_POWER)]);

    return { status: "compared", height, compared: bonded.length, differences: diffValues("active set", new Map(bonded), powers) };
  }

  /** Null when the powers the chain started with are missing, since a validator that never changed since would be missing too. */
  async #readPowers(tx: ChainTransaction): Promise<Map<string, string> | null> {
    const [first] = await tx
      .select({
        power: sql<string | null>`min(${ValidatorPowerDays.height})`,
        block: sql<string | null>`(SELECT min(${Blocks.height}) FROM ${Blocks})`
      })
      .from(ValidatorPowerDays);
    if (first.power === null || first.block === null || Number(first.power) >= Number(first.block)) return null;

    const latest = await tx
      .selectDistinctOn([ValidatorPowerDays.hexAddress], { hexAddress: ValidatorPowerDays.hexAddress, power: ValidatorPowerDays.power })
      .from(ValidatorPowerDays)
      .orderBy(asc(ValidatorPowerDays.hexAddress), desc(ValidatorPowerDays.day));

    return new Map(latest.filter(({ power }) => power > 0).map(({ hexAddress, power }) => [hexAddress, String(power)]));
  }
}
