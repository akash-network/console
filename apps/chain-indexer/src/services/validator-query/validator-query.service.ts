import { and, asc, eq, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Accounts, Blocks, Delegations, Validators } from "@src/db/schema";
import type { VotingRecord } from "@src/http-schemas/validator-voting-record.schema";
import type { Validator, ValidatorDetail, ValidatorStatus } from "@src/http-schemas/validators.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { ValidatorRow } from "@src/services/validator-query/validator-mapping";
import { toValidator } from "@src/services/validator-query/validator-mapping";
import { uptimeOf } from "@src/services/validator-uptime/uptime-mapping";
import { ValidatorUptimeService } from "@src/services/validator-uptime/validator-uptime.service";
import { ValidatorVotingRecordService } from "@src/services/validator-voting-record/validator-voting-record.service";

/** The proposer count reads this many of the latest blocks by key range. */
export const RECENT_BLOCKS_WINDOW = 10_000;

const NO_VOTING_RECORD: VotingRecord = { createdTime: null, possible: 0, cast: 0 };

/**
 * Read side of the validators the staking snapshot reconciles: the table holds a few hundred rows, so the list is read whole. A validator's
 * delegators are counted from the snapshot's delegations, its proposed blocks from a key range of the latest blocks and its uptime from the stored commit signatures.
 */
@singleton()
export class ValidatorQueryService {
  readonly #db: ChainDatabase;
  readonly #uptime: ValidatorUptimeService;
  readonly #votingRecord: ValidatorVotingRecordService;

  constructor(
    @inject(CHAIN_DB) db: ChainDatabase,
    @inject(ValidatorUptimeService) uptime: ValidatorUptimeService,
    @inject(ValidatorVotingRecordService) votingRecord: ValidatorVotingRecordService
  ) {
    this.#db = db;
    this.#uptime = uptime;
    this.#votingRecord = votingRecord;
  }

  async list(status?: ValidatorStatus): Promise<Validator[]> {
    const [rows, bondedTokens, uptimes, votingRecords] = await Promise.all([
      this.#db
        .select()
        .from(Validators)
        .where(status === undefined ? undefined : eq(Validators.status, status))
        .orderBy(sql`${Validators.tokens} DESC NULLS LAST`, asc(Validators.operatorAddress)),
      this.#sumBondedTokens(),
      this.#uptime.listByHexAddress(),
      this.#votingRecord.listByOperatorAddress()
    ]);
    return rows.map(row => ({
      ...toValidator(row, bondedTokens),
      uptime: uptimeOf(uptimes.window, uptimes.countsByHexAddress, row.hexAddress),
      votingRecord: votingRecords.get(row.operatorAddress) ?? NO_VOTING_RECORD
    }));
  }

  async getByOperatorAddress(operatorAddress: string): Promise<ValidatorDetail | null> {
    const [row] = await this.#db.select().from(Validators).where(eq(Validators.operatorAddress, operatorAddress));
    if (!row) {
      return null;
    }

    const [bondedTokens, delegatorCount, proposed, { uptime, recentBlocks }, votingRecords, inactiveSince, selfDelegation] = await Promise.all([
      this.#sumBondedTokens(),
      this.#countDelegators(operatorAddress),
      row.hexAddress === null ? 0 : this.#countRecentlyProposed(row.hexAddress),
      this.#uptime.getByHexAddress(row.hexAddress),
      this.#votingRecord.listByOperatorAddress(operatorAddress),
      this.#findInactiveSince(row),
      this.#findSelfDelegation(row)
    ]);
    return {
      ...toValidator(row, bondedTokens),
      uptime,
      votingRecord: votingRecords.get(operatorAddress) ?? NO_VOTING_RECORD,
      details: row.details,
      securityContact: row.securityContact,
      minSelfDelegation: row.minSelfDelegation,
      unbondingHeight: row.unbondingHeight,
      unbondingTime: row.unbondingTime?.toISOString() ?? null,
      inactiveSince,
      selfDelegation,
      outstandingRewards: row.outstandingRewards,
      accumulatedCommission: row.accumulatedCommission,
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

  /** The chain keeps the height a validator last left the active set at, also after it returns, so an active one's is ignored. */
  async #findInactiveSince({ status, unbondingHeight }: ValidatorRow): Promise<string | null> {
    if (status === "bonded" || unbondingHeight === null) return null;

    const [block] = await this.#db.select({ datetime: Blocks.datetime }).from(Blocks).where(eq(Blocks.height, unbondingHeight));
    return block?.datetime.toISOString() ?? null;
  }

  async #findSelfDelegation({ operatorAddress, accountAddress, tokens, delegatorShares }: ValidatorRow): Promise<string | null> {
    if (accountAddress === null || tokens === null) return null;

    const [delegation] = await this.#db
      .select({ amount: sql<string | null>`trunc(${Delegations.shares} * ${tokens}::numeric / NULLIF(${delegatorShares}::numeric, 0))::text` })
      .from(Delegations)
      .innerJoin(Accounts, eq(Accounts.id, Delegations.delegatorAccountId))
      .where(and(eq(Accounts.address, accountAddress), eq(Delegations.validatorOperatorAddress, operatorAddress)));
    return delegation?.amount ?? "0";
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
