import { asc, eq, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Blocks, Delegations, Validators } from "@src/db/schema";
import type { Validator, ValidatorDetail, ValidatorStatus } from "@src/http-schemas/validators.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { toValidator } from "@src/services/validator-query/validator-mapping";

/** The proposer count reads this many of the latest blocks by key range; commit signatures are not stored, so it is the only liveness figure served. */
export const RECENT_BLOCKS_WINDOW = 10_000;

/**
 * Read side of the validators the staking snapshot reconciles: the table holds a few hundred rows, so the list is read whole. A validator's
 * delegators are counted from the snapshot's delegations and its proposed blocks from a key range of the latest blocks.
 */
@singleton()
export class ValidatorQueryService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  async list(status?: ValidatorStatus): Promise<Validator[]> {
    const [rows, bondedTokens] = await Promise.all([
      this.#db
        .select()
        .from(Validators)
        .where(status === undefined ? undefined : eq(Validators.status, status))
        .orderBy(sql`${Validators.tokens} DESC NULLS LAST`, asc(Validators.operatorAddress)),
      this.#sumBondedTokens()
    ]);
    return rows.map(row => toValidator(row, bondedTokens));
  }

  async getByOperatorAddress(operatorAddress: string): Promise<ValidatorDetail | null> {
    const [row] = await this.#db.select().from(Validators).where(eq(Validators.operatorAddress, operatorAddress));
    if (!row) {
      return null;
    }

    const [bondedTokens, delegatorCount, proposed] = await Promise.all([
      this.#sumBondedTokens(),
      this.#countDelegators(operatorAddress),
      row.hexAddress === null ? 0 : this.#countRecentlyProposed(row.hexAddress)
    ]);
    return {
      ...toValidator(row, bondedTokens),
      details: row.details,
      securityContact: row.securityContact,
      minSelfDelegation: row.minSelfDelegation,
      unbondingHeight: row.unbondingHeight,
      unbondingTime: row.unbondingTime?.toISOString() ?? null,
      delegatorCount,
      recentBlocks: { window: RECENT_BLOCKS_WINDOW, proposed }
    };
  }

  async #sumBondedTokens(): Promise<number> {
    const [row] = await this.#db
      .select({ total: sql<string | null>`sum(${Validators.tokens})` })
      .from(Validators)
      .where(eq(Validators.status, "bonded"));
    return Number(row?.total ?? 0);
  }

  async #countDelegators(operatorAddress: string): Promise<number> {
    const [row] = await this.#db
      .select({ count: sql<number>`count(*)::integer` })
      .from(Delegations)
      .where(eq(Delegations.validatorOperatorAddress, operatorAddress));
    return row.count;
  }

  async #countRecentlyProposed(hexAddress: string): Promise<number> {
    const [row] = await this.#db
      .select({ count: sql<number>`count(*)::integer` })
      .from(Blocks)
      .where(
        sql`${Blocks.height} > (SELECT COALESCE(max(${Blocks.height}), 0) FROM ${Blocks}) - ${RECENT_BLOCKS_WINDOW} AND ${Blocks.proposerAddress} = ${hexAddress}`
      );
    return row.count;
  }
}
