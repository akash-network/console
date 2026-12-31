import { and, desc, eq, gt, isNull, lte, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { decFromString } from "@src/akash/dec";
import { Blocks, IndexerState, Leases, NetworkLeaseExpiries, NetworkRollups, NetworkState, Providers } from "@src/db/schema";
import { activeLeaseFilter, selectActiveLeaseExpiries } from "@src/network/active-lease-expiries";
import { SYNC_STREAM } from "@src/pipeline/block-committer.service";
import { readModulesUnderReplay } from "@src/pipeline/module-replay/replay-markers";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { LoggerService } from "@src/providers/logging.provider";

const DEFAULT_ROLLUP_SAMPLE_SIZE = 5;

const RATE_FIELD_BY_DENOM = { uakt: "activeUaktRate", uusdc: "activeUusdcRate", uact: "activeUactRate" } as const;

const EXPIRY_FIELDS = [
  "leaseCount",
  "cpuUnits",
  "gpuUnits",
  "memoryBytes",
  "ephemeralStorageBytes",
  "persistentStorageBytes",
  "uaktRate",
  "uusdcRate",
  "uactRate"
] as const;

type ExpiryRow = Record<(typeof EXPIRY_FIELDS)[number], string>;

interface LeaseAggregates {
  activeLeaseCount: number;
  totalLeaseCount: number;
  activeCpuUnits: number;
  activeGpuUnits: number;
  activeMemoryBytes: number;
  activeEphemeralStorageBytes: number;
  activePersistentStorageBytes: number;
}

interface Mismatch {
  scope: string;
  field: string;
  expected: string;
  actual: string;
}

/**
 * Proves the incremental network aggregates match a manual recomputation from the leases table,
 * inside one REPEATABLE READ snapshot so the comparison cannot straddle a commit. The current
 * `network_state` row is checked in full against the leases active at its watermark (open, with a
 * predicted close height above it): counts, resources, per-denom rates, provider count and the
 * watermark vs the sync checkpoint, plus the expiry schedule those leases imply. The running
 * transaction count is checked against the blocks since the last day close. Accrued spend and
 * the historical active figures depend on predicted close heights that later deposits overwrite, so
 * sampled rollups only re-derive their lease total.
 */
@singleton()
export class NetworkStatsReconciler {
  readonly #db: ChainDatabase;
  readonly #logger: LoggerService;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(LoggerService) logger: LoggerService) {
    this.#db = db;
    this.#logger = logger;
    this.#logger.setContext("NETWORK_RECONCILE");
  }

  async reconcile({ rollupSampleSize = DEFAULT_ROLLUP_SAMPLE_SIZE }: { rollupSampleSize?: number } = {}): Promise<boolean> {
    const mismatches = await this.#db.transaction(async tx => this.#collectMismatches(tx, rollupSampleSize), {
      isolationLevel: "repeatable read",
      accessMode: "read only"
    });

    if (mismatches === undefined) {
      return false;
    }

    for (const mismatch of mismatches) {
      this.#logger.error({ event: "NETWORK_RECONCILE_MISMATCH", ...mismatch });
    }
    const ok = mismatches.length === 0;
    this.#logger[ok ? "info" : "error"]({ event: ok ? "NETWORK_RECONCILE_OK" : "NETWORK_RECONCILE_FAILED", mismatches: mismatches.length });
    return ok;
  }

  async #collectMismatches(tx: ChainTransaction, rollupSampleSize: number): Promise<Mismatch[] | undefined> {
    if ((await readModulesUnderReplay(tx)).includes("akash")) {
      this.#logger.warn({ event: "NETWORK_RECONCILE_MODULE_UNDER_REPLAY", module: "akash" });
      return undefined;
    }

    const [state] = await tx.select().from(NetworkState);
    if (!state) {
      const { totalLeaseCount } = await this.#leaseAggregates(tx, 0);
      if (totalLeaseCount === 0) {
        this.#logger.info({ event: "NETWORK_RECONCILE_EMPTY" });
        return [];
      }
      this.#logger.error({ event: "NETWORK_RECONCILE_NO_STATE", totalLeaseCount });
      return undefined;
    }

    return [
      ...(await this.#checkCurrentState(tx, state)),
      ...(await this.#checkRates(tx, state)),
      ...(await this.#checkExpiries(tx, state)),
      ...(await this.#checkTransactionCount(tx, state)),
      ...(await this.#checkRollups(tx, rollupSampleSize))
    ];
  }

  async #checkCurrentState(tx: ChainTransaction, state: typeof NetworkState.$inferSelect): Promise<Mismatch[]> {
    const mismatches: Mismatch[] = [];
    const recomputed = await this.#leaseAggregates(tx, state.lastAggregatedHeight);

    for (const field of Object.keys(recomputed) as (keyof LeaseAggregates)[]) {
      if (state[field] !== recomputed[field]) {
        mismatches.push({ scope: "network_state", field, expected: String(recomputed[field]), actual: String(state[field]) });
      }
    }

    const [providerRow] = await tx
      .select({ value: sql<number>`COUNT(*)`.mapWith(Number) })
      .from(Providers)
      .where(isNull(Providers.deletedHeight));
    if (state.activeProviderCount !== providerRow.value) {
      mismatches.push({ scope: "network_state", field: "activeProviderCount", expected: String(providerRow.value), actual: String(state.activeProviderCount) });
    }

    const [checkpoint] = await tx.select().from(IndexerState).where(eq(IndexerState.stream, SYNC_STREAM));
    if (checkpoint && checkpoint.lastHeight !== state.lastAggregatedHeight) {
      mismatches.push({
        scope: "network_state",
        field: "lastAggregatedHeight",
        expected: String(checkpoint.lastHeight),
        actual: String(state.lastAggregatedHeight)
      });
    }

    return mismatches;
  }

  async #checkRates(tx: ChainTransaction, state: typeof NetworkState.$inferSelect): Promise<Mismatch[]> {
    const rows = await tx
      .select({ denom: Leases.denom, rate: sql<string>`SUM(${Leases.price})` })
      .from(Leases)
      .where(activeLeaseFilter(state.lastAggregatedHeight))
      .groupBy(Leases.denom);
    const rateByDenom = new Map(rows.map(row => [row.denom, decFromString(row.rate)]));

    const mismatches: Mismatch[] = [];
    for (const [denom, field] of Object.entries(RATE_FIELD_BY_DENOM)) {
      const expected = rateByDenom.get(denom) ?? 0n;
      const actual = decFromString(state[field]);
      if (actual !== expected) {
        mismatches.push({ scope: "network_state", field, expected: expected.toString(), actual: actual.toString() });
      }
    }
    return mismatches;
  }

  async #checkExpiries(tx: ChainTransaction, state: typeof NetworkState.$inferSelect): Promise<Mismatch[]> {
    const expectedRows = await selectActiveLeaseExpiries(tx, state.lastAggregatedHeight);
    const actualRows = await tx.select().from(NetworkLeaseExpiries);

    const expected = new Map(expectedRows.map(({ height, ...row }) => [BigInt(height), normalizeExpiry(row)]));
    const actual = new Map(actualRows.map(({ height, ...row }) => [BigInt(height), normalizeExpiry(row)]));

    const mismatches: Mismatch[] = [];
    for (const height of new Set([...expected.keys(), ...actual.keys()])) {
      for (const field of EXPIRY_FIELDS) {
        const want = expected.get(height)?.[field] ?? "0";
        const got = actual.get(height)?.[field] ?? "0";
        if (want !== got) {
          mismatches.push({ scope: `network_lease_expiries:${height}`, field, expected: want, actual: got });
        }
      }
    }
    return mismatches;
  }

  /** Only the blocks after the last day close are summed, so the check stays cheap however long the chain is. */
  async #checkTransactionCount(tx: ChainTransaction, state: typeof NetworkState.$inferSelect): Promise<Mismatch[]> {
    const [lastClose] = await tx
      .select({ closeHeight: NetworkRollups.closeHeight, totalTxCount: NetworkRollups.totalTxCount })
      .from(NetworkRollups)
      .orderBy(desc(NetworkRollups.date))
      .limit(1);
    const [sinceClose] = await tx
      .select({ value: sql<number>`COALESCE(SUM(${Blocks.txCount}), 0)`.mapWith(Number) })
      .from(Blocks)
      .where(and(gt(Blocks.height, lastClose?.closeHeight ?? 0), lte(Blocks.height, state.lastAggregatedHeight)));

    const expected = (lastClose?.totalTxCount ?? 0) + sinceClose.value;
    return state.totalTxCount === expected
      ? []
      : [{ scope: "network_state", field: "totalTxCount", expected: String(expected), actual: String(state.totalTxCount) }];
  }

  async #checkRollups(tx: ChainTransaction, rollupSampleSize: number): Promise<Mismatch[]> {
    const rollups = await tx.select().from(NetworkRollups).orderBy(desc(NetworkRollups.date)).limit(rollupSampleSize);

    const mismatches: Mismatch[] = [];
    for (const rollup of rollups) {
      const [row] = await tx
        .select({ value: sql<number>`COUNT(*)`.mapWith(Number) })
        .from(Leases)
        .where(sql`${Leases.createdHeight} <= ${rollup.closeHeight}`);
      if (rollup.totalLeaseCount !== row.value) {
        mismatches.push({
          scope: `network_rollups:${rollup.date}`,
          field: "totalLeaseCount",
          expected: String(row.value),
          actual: String(rollup.totalLeaseCount)
        });
      }
    }
    return mismatches;
  }

  async #leaseAggregates(tx: ChainTransaction, height: number): Promise<LeaseAggregates> {
    const active = activeLeaseFilter(height);
    const [row] = await tx
      .select({
        activeLeaseCount: sql<number>`COUNT(*) FILTER (WHERE ${active})`.mapWith(Number),
        totalLeaseCount: sql<number>`COUNT(*)`.mapWith(Number),
        activeCpuUnits: sql<number>`COALESCE(SUM(${Leases.cpuUnits}) FILTER (WHERE ${active}), 0)`.mapWith(Number),
        activeGpuUnits: sql<number>`COALESCE(SUM(${Leases.gpuUnits}) FILTER (WHERE ${active}), 0)`.mapWith(Number),
        activeMemoryBytes: sql<number>`COALESCE(SUM(${Leases.memoryBytes}) FILTER (WHERE ${active}), 0)`.mapWith(Number),
        activeEphemeralStorageBytes: sql<number>`COALESCE(SUM(${Leases.ephemeralStorageBytes}) FILTER (WHERE ${active}), 0)`.mapWith(Number),
        activePersistentStorageBytes: sql<number>`COALESCE(SUM(${Leases.persistentStorageBytes}) FILTER (WHERE ${active}), 0)`.mapWith(Number)
      })
      .from(Leases);
    return row;
  }
}

function normalizeExpiry(row: Record<(typeof EXPIRY_FIELDS)[number], string | number>): ExpiryRow {
  return Object.fromEntries(
    EXPIRY_FIELDS.map(field => [field, field.endsWith("Rate") ? decFromString(String(row[field])).toString() : BigInt(row[field]).toString()])
  ) as ExpiryRow;
}
