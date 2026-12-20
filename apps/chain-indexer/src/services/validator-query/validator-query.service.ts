import { asc, eq, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Blocks, Delegations, Validators } from "@src/db/schema";
import type { Validator, ValidatorDetail, ValidatorStatus } from "@src/http-schemas/validators.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { toValidator } from "@src/services/validator-query/validator-mapping";
import { uptimeOf } from "@src/services/validator-uptime/uptime-mapping";
import { ValidatorUptimeService } from "@src/services/validator-uptime/validator-uptime.service";

/** The proposer count reads this many of the latest blocks by key range. */
export const RECENT_BLOCKS_WINDOW = 10_000;

/**
 * Read side of the validators the staking snapshot reconciles: the table holds a few hundred rows, so the list is read whole. A validator's
 * delegators are counted from the snapshot's delegations, its proposed blocks from a key range of the latest blocks and its uptime from the stored commit signatures.
 */
@singleton()
export class ValidatorQueryService {
  readonly #db: ChainDatabase;
  readonly #uptime: ValidatorUptimeService;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(ValidatorUptimeService) uptime: ValidatorUptimeService) {
    this.#db = db;
    this.#uptime = uptime;
  }

  async list(status?: ValidatorStatus): Promise<Validator[]> {
    const [rows, bondedTokens, uptimes] = await Promise.all([
      this.#db
        .select()
        .from(Validators)
        .where(status === undefined ? undefined : eq(Validators.status, status))
        .orderBy(sql`${Validators.tokens} DESC NULLS LAST`, asc(Validators.operatorAddress)),
      this.#sumBondedTokens(),
      this.#uptime.listByHexAddress()
    ]);
    return rows.map(row => ({ ...toValidator(row, bondedTokens), uptime: uptimeOf(uptimes.window, uptimes.countsByHexAddress, row.hexAddress) }));
  }

  async getByOperatorAddress(operatorAddress: string): Promise<ValidatorDetail | null> {
    const [row] = await this.#db.select().from(Validators).where(eq(Validators.operatorAddress, operatorAddress));
    if (!row) {
      return null;
    }

    const [bondedTokens, delegatorCount, proposed, { uptime, recentBlocks }] = await Promise.all([
      this.#sumBondedTokens(),
      this.#countDelegators(operatorAddress),
      row.hexAddress === null ? 0 : this.#countRecentlyProposed(row.hexAddress),
      this.#uptime.getByHexAddress(row.hexAddress)
    ]);
    return {
      ...toValidator(row, bondedTokens),
      uptime,
      details: row.details,
      securityContact: row.securityContact,
      minSelfDelegation: row.minSelfDelegation,
      unbondingHeight: row.unbondingHeight,
      unbondingTime: row.unbondingTime?.toISOString() ?? null,
      delegatorCount,
      recentBlocks: { window: RECENT_BLOCKS_WINDOW, proposed, signatures: recentBlocks }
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
