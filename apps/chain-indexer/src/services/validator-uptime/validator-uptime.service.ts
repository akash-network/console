import { between, eq, gt, max, min, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import type { EnvConfig } from "@src/config/env.config";
import { Blocks, BlockSignatures, ConsensusAddresses, Validators } from "@src/db/schema";
import type {
  RecentBlockSignature,
  Uptime,
  UptimeCounts,
  UptimeWindow,
  ValidatorIdentity,
  ValidatorUptimeDetail,
  ValidatorUptimeList
} from "@src/http-schemas/validator-uptime.schema";
import { APP_CONFIG } from "@src/providers/app-config.provider";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { ValidatorAddressLookup } from "@src/services/validator-uptime/uptime-mapping";
import { buildRecentBlocks, toUptimeCounts, toValidatorAddressLookup } from "@src/services/validator-uptime/uptime-mapping";

export const RECENT_BLOCKS_GRID_SIZE = 100;

interface HeightRange {
  fromHeight: number;
  toHeight: number;
}

export interface ConsensusAddressUptime {
  uptime: Uptime;
  recentBlocks: RecentBlockSignature[];
}

export interface UptimeByHexAddress {
  window: UptimeWindow;
  countsByHexAddress: ReadonlyMap<string, UptimeCounts>;
}

type UptimeRow = {
  hexAddress: string;
  operatorAddress: string | null;
  moniker: string | null;
  signed: number;
  missed: number;
};

/**
 * Uptime over the latest `VALIDATOR_SIGNATURE_WINDOW_BLOCKS` committed heights, counted back from the newest stored commit. A height counts for a
 * validator only when its commit's set included it, so a validator that joined or left the set within the window is not charged for the other heights.
 */
@singleton()
export class ValidatorUptimeService {
  readonly #db: ChainDatabase;
  readonly #windowBlocks: number;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(APP_CONFIG) config: EnvConfig) {
    this.#db = db;
    this.#windowBlocks = config.VALIDATOR_SIGNATURE_WINDOW_BLOCKS;
  }

  async list(): Promise<ValidatorUptimeList> {
    const range = await this.#findWindowRange();
    const rows = range ? await this.#countAllValidators(range) : [];
    return {
      ...this.#windowOf(range),
      validators: rows.map(row => ({
        operatorAddress: row.operatorAddress,
        hexAddress: row.hexAddress,
        moniker: row.moniker,
        ...toUptimeCounts(row.signed, row.missed)
      }))
    };
  }

  /** Every validator's counts from one aggregate over the window, for a list that embeds each row's uptime. */
  async listByHexAddress(): Promise<UptimeByHexAddress> {
    const range = await this.#findWindowRange();
    const rows = range ? await this.#countAllValidators(range) : [];
    return { window: this.#windowOf(range), countsByHexAddress: new Map(rows.map(row => [row.hexAddress, toUptimeCounts(row.signed, row.missed)])) };
  }

  async get(address: string): Promise<ValidatorUptimeDetail | null> {
    const lookup = toValidatorAddressLookup(address);
    const identity = lookup && (await this.#findIdentity(lookup));
    if (!identity) {
      return null;
    }

    const validatorId = await this.#findConsensusAddressId(identity.hexAddress);
    if (validatorId === null && identity.operatorAddress === null) {
      return null;
    }

    return { ...identity, ...(await this.#uptimeOf(validatorId, identity.hexAddress)) };
  }

  async getByHexAddress(hexAddress: string | null): Promise<ConsensusAddressUptime> {
    const validatorId = hexAddress === null ? null : await this.#findConsensusAddressId(hexAddress);
    return await this.#uptimeOf(validatorId, hexAddress);
  }

  async #uptimeOf(validatorId: number | null, hexAddress: string | null): Promise<ConsensusAddressUptime> {
    const range = await this.#findWindowRange();
    if (!range) {
      return { uptime: { ...this.#windowOf(null), ...toUptimeCounts(0, 0) }, recentBlocks: [] };
    }

    const [counts, recentBlocks] = await Promise.all([
      validatorId === null ? toUptimeCounts(0, 0) : this.#countValidator(validatorId, range),
      this.#loadRecentBlocks(range, validatorId, hexAddress)
    ]);
    return { uptime: { ...this.#windowOf(range), ...counts }, recentBlocks };
  }

  #windowOf(range: HeightRange | null): UptimeWindow {
    return { window: this.#windowBlocks, fromHeight: range?.fromHeight ?? null, toHeight: range?.toHeight ?? null };
  }

  async #findConsensusAddressId(hexAddress: string): Promise<number | null> {
    const [row] = await this.#db.select({ id: ConsensusAddresses.id }).from(ConsensusAddresses).where(eq(ConsensusAddresses.hexAddress, hexAddress));
    return row?.id ?? null;
  }

  async #findWindowRange(): Promise<HeightRange | null> {
    const [{ toHeight }] = await this.#db.select({ toHeight: max(BlockSignatures.height) }).from(BlockSignatures);
    if (toHeight === null) {
      return null;
    }

    const [{ fromHeight }] = await this.#db
      .select({ fromHeight: min(BlockSignatures.height) })
      .from(BlockSignatures)
      .where(gt(BlockSignatures.height, toHeight - this.#windowBlocks));
    return { fromHeight: fromHeight as number, toHeight };
  }

  async #findIdentity(lookup: ValidatorAddressLookup): Promise<ValidatorIdentity | null> {
    const condition = "operatorAddress" in lookup ? eq(Validators.operatorAddress, lookup.operatorAddress) : eq(Validators.hexAddress, lookup.hexAddress);
    const [validator] = await this.#db
      .select({ operatorAddress: Validators.operatorAddress, hexAddress: Validators.hexAddress, moniker: Validators.moniker })
      .from(Validators)
      .where(condition);

    if (validator?.hexAddress) {
      return { operatorAddress: validator.operatorAddress, hexAddress: validator.hexAddress, moniker: validator.moniker };
    }
    return "hexAddress" in lookup ? { operatorAddress: null, hexAddress: lookup.hexAddress, moniker: null } : null;
  }

  async #countValidator(validatorId: number, range: HeightRange): Promise<UptimeCounts> {
    const [row] = await this.#db
      .select({
        signed: sql<number>`count(*) FILTER (WHERE ${validatorId} = ANY(${BlockSignatures.signedValidatorIds}) OR ${validatorId} = ANY(${BlockSignatures.nilValidatorIds}))::integer`,
        missed: sql<number>`count(*) FILTER (WHERE ${validatorId} = ANY(${BlockSignatures.missedValidatorIds}))::integer`
      })
      .from(BlockSignatures)
      .where(between(BlockSignatures.height, range.fromHeight, range.toHeight));
    return toUptimeCounts(row.signed, row.missed);
  }

  async #countAllValidators(range: HeightRange): Promise<UptimeRow[]> {
    const rows = await this.#db.execute<UptimeRow>(sql`
      WITH counted AS (
        SELECT unnest(${BlockSignatures.signedValidatorIds} || ${BlockSignatures.nilValidatorIds}) AS validator_id, 1 AS signed, 0 AS missed
        FROM ${BlockSignatures}
        WHERE ${BlockSignatures.height} BETWEEN ${range.fromHeight} AND ${range.toHeight}
        UNION ALL
        SELECT unnest(${BlockSignatures.missedValidatorIds}), 0, 1
        FROM ${BlockSignatures}
        WHERE ${BlockSignatures.height} BETWEEN ${range.fromHeight} AND ${range.toHeight}
      ),
      totals AS (
        SELECT validator_id, sum(signed)::integer AS signed, sum(missed)::integer AS missed
        FROM counted
        GROUP BY validator_id
      )
      SELECT ca.hex_address AS "hexAddress", v.operator_address AS "operatorAddress", v.moniker, totals.signed, totals.missed
      FROM totals
      JOIN ${ConsensusAddresses} ca ON ca.id = totals.validator_id
      LEFT JOIN ${Validators} v ON v.hex_address = ca.hex_address
      ORDER BY totals.missed DESC, ca.hex_address
    `);
    return [...rows];
  }

  async #loadRecentBlocks(range: HeightRange, validatorId: number | null, hexAddress: string | null): Promise<RecentBlockSignature[]> {
    const oldestHeight = Math.max(range.fromHeight, range.toHeight - RECENT_BLOCKS_GRID_SIZE + 1);
    const [signatures, blocks] = await Promise.all([
      this.#db
        .select()
        .from(BlockSignatures)
        .where(between(BlockSignatures.height, oldestHeight, range.toHeight)),
      this.#db
        .select({ height: Blocks.height, proposerAddress: Blocks.proposerAddress })
        .from(Blocks)
        .where(between(Blocks.height, oldestHeight, range.toHeight))
    ]);

    return buildRecentBlocks({
      ...range,
      size: RECENT_BLOCKS_GRID_SIZE,
      validatorId,
      hexAddress,
      signatures,
      proposers: new Map(blocks.map(block => [block.height, block.proposerAddress]))
    });
  }
}
