import { and, count, desc, eq, gt, isNull, lt, lte, or } from "drizzle-orm";
import chunk from "lodash/chunk";
import { inject, singleton } from "tsyringe";

import { decFromString, decToString } from "@src/akash/dec";
import type { NetworkBlockDelta, NetworkContribution } from "@src/akash/network-delta";
import { addContribution, emptyContribution, isEmptyContribution } from "@src/akash/network-delta";
import { INSERT_CHUNK_SIZE } from "@src/db/insert-chunk-size";
import { NetworkBlockTotals, NetworkRollups, NetworkState, Providers } from "@src/db/schema";
import { expiryRowToContribution, selectActiveLeaseExpiries } from "@src/network/active-lease-expiries";
import { DayCloseUsdService } from "@src/network/day-close-usd.service";
import { LeaseExpiryStore } from "@src/network/lease-expiry-store.service";
import type { ChainTransaction } from "@src/providers/db.provider";
import { LoggerService } from "@src/providers/logging.provider";

export interface NetworkWriteOptions {
  /** While the provider module is under replay its table is being rebuilt, so the last known count is carried instead of counting rows that are not there yet. */
  providerCountFrozen?: boolean;
  /** The batch created, updated or deleted a provider, so the stored count may no longer match the table. */
  providersChanged?: boolean;
}

export interface NetworkBlockRef {
  height: number;
  datetime: Date;
  transactions: readonly unknown[];
}

interface RunningNetworkState {
  lastAggregatedHeight: number;
  lastAggregatedAt: Date;
  activeLeaseCount: number;
  totalLeaseCount: number;
  totalTxCount: number;
  activeProviderCount: number;
  activeCpuUnits: number;
  activeGpuUnits: number;
  activeMemoryBytes: number;
  activeEphemeralStorageBytes: number;
  activePersistentStorageBytes: number;
  totalUaktSpent: bigint;
  totalUusdcSpent: bigint;
  totalUactSpent: bigint;
  activeUaktRate: bigint;
  activeUusdcRate: bigint;
  activeUactRate: bigint;
}

const SINGLETON_ID = 1;

const DAY_MS = 24 * 60 * 60 * 1_000;

/** The dashboard compares the newest block with the first blocks 24 and 48 hours before it, so their totals have to outlive two days. */
const BLOCK_TOTALS_RETENTION_MS = 3 * DAY_MS;

const TRACKED_DENOMS = {
  uakt: { rate: "activeUaktRate", spent: "totalUaktSpent" },
  uusdc: { rate: "activeUusdcRate", spent: "totalUusdcSpent" },
  uact: { rate: "activeUactRate", spent: "totalUactSpent" }
} as const;

type TrackedDenom = keyof typeof TRACKED_DENOMS;

function isTrackedDenom(denom: string): denom is TrackedDenom {
  return Object.hasOwn(TRACKED_DENOMS, denom);
}

function utcDay(datetime: Date): string {
  return datetime.toISOString().slice(0, 10);
}

/**
 * Maintains the singleton current-network-state row and the append-only daily rollups inside the
 * block transaction, from the per-block deltas the akash writer measured across its reducer fold.
 * Every aggregated block also drops the leases whose predicted close height it reaches, accrues
 * one block of spend at the active leases' summed price, as the legacy dashboard did, and adds its
 * transactions to the running transaction count. The totals of the newest block and of every block
 * of the last few days are kept per block, since the dashboard compares against blocks a day or two back.
 * The row is locked FOR UPDATE and `last_aggregated_height` is the replay watermark, so duplicate
 * commits and overlapping writers fold each block exactly once. A UTC day is closed atomically with
 * the first block of the following day; the closed day's USD is filled immediately when its price is
 * already known (backfill), and otherwise later by the price job via DayCloseUsdService.
 */
@singleton()
export class NetworkStatsWriter {
  readonly #dayCloseUsd: DayCloseUsdService;
  readonly #expiries: LeaseExpiryStore;
  readonly #logger: LoggerService;
  /** The aggregate height this process last wrote with a provider count that matched the table; a row still at that height was not moved by a rolled-back or foreign commit since. */
  #providerCountCurrentAt: number | null = null;

  constructor(
    @inject(DayCloseUsdService) dayCloseUsd: DayCloseUsdService,
    @inject(LeaseExpiryStore) expiries: LeaseExpiryStore,
    @inject(LoggerService) logger: LoggerService
  ) {
    this.#dayCloseUsd = dayCloseUsd;
    this.#expiries = expiries;
    this.#logger = logger;
    this.#logger.setContext("NETWORK_STATS");
  }

  async write(tx: ChainTransaction, blocks: NetworkBlockRef[], deltas: NetworkBlockDelta[], options: NetworkWriteOptions = {}): Promise<void> {
    if (blocks.length === 0) {
      return;
    }

    const state = (await this.#lockState(tx)) ?? (await this.#createStateRow(tx, blocks[0]));
    const deltaByHeight = new Map(deltas.map(delta => [delta.height, delta]));
    const pending = blocks.filter(block => block.height > state.lastAggregatedHeight);
    if (pending.length === 0) {
      return;
    }

    const watermark = state.lastAggregatedHeight;
    const lastHeight = pending[pending.length - 1].height;
    const schedule = await this.#expiries.takeDue(tx, watermark, lastHeight);
    const adjustments = new Map<bigint, NetworkContribution>();
    const keepsTotalsSince = Date.now() - BLOCK_TOTALS_RETENTION_MS;
    const blockTotals: (typeof NetworkBlockTotals.$inferInsert)[] = [];

    for (const block of pending) {
      if (utcDay(block.datetime) > utcDay(state.lastAggregatedAt)) {
        await this.#closeDay(tx, state, options);
      }
      const delta = deltaByHeight.get(block.height);
      if (delta) {
        this.#applyDelta(state, delta);
        mergeInto(schedule, delta.expiryAdjustments);
        mergeInto(adjustments, delta.expiryAdjustments);
      }
      const expiring = schedule.get(BigInt(block.height));
      if (expiring) {
        this.#applyContribution(state, expiring, -1, block.height);
      }
      this.#accrueSpend(state);
      state.totalTxCount += block.transactions.length;
      state.lastAggregatedHeight = block.height;
      state.lastAggregatedAt = block.datetime;
      if (block.height === lastHeight || block.datetime.getTime() >= keepsTotalsSince) {
        blockTotals.push(toBlockTotals(state));
      }
    }

    await this.#expiries.addLater(tx, new Map([...adjustments].filter(([height]) => height > BigInt(lastHeight))));

    if (!options.providerCountFrozen && (options.providersChanged || watermark !== this.#providerCountCurrentAt)) {
      state.activeProviderCount = await this.#countProviders(tx);
    }
    await this.#flushState(tx, state);
    await this.#saveBlockTotals(tx, blockTotals);
    this.#providerCountCurrentAt = options.providerCountFrozen ? null : lastHeight;
  }

  /** A provider change written while the aggregates were skipped never reached the carried count, so the next write counts again. */
  forgetProviderCount(): void {
    this.#providerCountCurrentAt = null;
  }

  /** A provider replay rebuilds the table without passing through the aggregates, so its handoff stores the count it leaves behind. */
  async refreshProviderCount(tx: ChainTransaction): Promise<void> {
    await tx
      .update(NetworkState)
      .set({ activeProviderCount: await this.#countProviders(tx) })
      .where(eq(NetworkState.id, SINGLETON_ID));
  }

  /** The ACT migration rewrites lease denoms and prices in SQL, outside the deltas, so the active side is re-read from the leases it left behind. */
  async resyncActive(tx: ChainTransaction): Promise<void> {
    const [state] = await tx.select().from(NetworkState).where(eq(NetworkState.id, SINGLETON_ID));
    if (!state) {
      return;
    }

    const expiries = new Map(
      (await selectActiveLeaseExpiries(tx, state.lastAggregatedHeight)).map(expiry => [BigInt(expiry.height), expiryRowToContribution(expiry)])
    );
    await this.#expiries.replaceAll(tx, expiries);

    const active = emptyContribution();
    for (const contribution of expiries.values()) {
      addContribution(active, contribution);
    }
    await tx
      .update(NetworkState)
      .set({
        activeLeaseCount: active.leaseCount,
        activeCpuUnits: active.cpuUnits,
        activeGpuUnits: active.gpuUnits,
        activeMemoryBytes: active.memoryBytes,
        activeEphemeralStorageBytes: active.ephemeralStorageBytes,
        activePersistentStorageBytes: active.persistentStorageBytes,
        activeUaktRate: decToString(active.rateByDenom.get("uakt") ?? 0n),
        activeUusdcRate: decToString(active.rateByDenom.get("uusdc") ?? 0n),
        activeUactRate: decToString(active.rateByDenom.get("uact") ?? 0n)
      })
      .where(eq(NetworkState.id, SINGLETON_ID));
  }

  async #createStateRow(tx: ChainTransaction, firstBlock: NetworkBlockRef): Promise<RunningNetworkState> {
    await tx
      .insert(NetworkState)
      .values({ id: SINGLETON_ID, lastAggregatedHeight: firstBlock.height - 1, lastAggregatedAt: firstBlock.datetime })
      .onConflictDoNothing();
    return (await this.#lockState(tx)) as RunningNetworkState;
  }

  async #lockState(tx: ChainTransaction): Promise<RunningNetworkState | null> {
    const [row] = await tx.select().from(NetworkState).where(eq(NetworkState.id, SINGLETON_ID)).for("update");
    if (!row) {
      return null;
    }
    return {
      lastAggregatedHeight: row.lastAggregatedHeight,
      lastAggregatedAt: row.lastAggregatedAt,
      activeLeaseCount: row.activeLeaseCount,
      totalLeaseCount: row.totalLeaseCount,
      totalTxCount: row.totalTxCount,
      activeProviderCount: row.activeProviderCount,
      activeCpuUnits: row.activeCpuUnits,
      activeGpuUnits: row.activeGpuUnits,
      activeMemoryBytes: row.activeMemoryBytes,
      activeEphemeralStorageBytes: row.activeEphemeralStorageBytes,
      activePersistentStorageBytes: row.activePersistentStorageBytes,
      totalUaktSpent: decFromString(row.totalUaktSpent),
      totalUusdcSpent: decFromString(row.totalUusdcSpent),
      totalUactSpent: decFromString(row.totalUactSpent),
      activeUaktRate: decFromString(row.activeUaktRate),
      activeUusdcRate: decFromString(row.activeUusdcRate),
      activeUactRate: decFromString(row.activeUactRate)
    };
  }

  #applyDelta(state: RunningNetworkState, delta: NetworkBlockDelta): void {
    state.totalLeaseCount += delta.leasesCreated;
    this.#applyContribution(
      state,
      {
        leaseCount: delta.activeLeaseDelta,
        cpuUnits: delta.cpuUnitsDelta,
        gpuUnits: delta.gpuUnitsDelta,
        memoryBytes: delta.memoryBytesDelta,
        ephemeralStorageBytes: delta.ephemeralStorageBytesDelta,
        persistentStorageBytes: delta.persistentStorageBytesDelta,
        rateByDenom: delta.rateDeltaByDenom
      },
      1,
      delta.height
    );
  }

  #applyContribution(state: RunningNetworkState, contribution: NetworkContribution, sign: 1 | -1, height: number): void {
    state.activeLeaseCount += sign * contribution.leaseCount;
    state.activeCpuUnits += sign * contribution.cpuUnits;
    state.activeGpuUnits += sign * contribution.gpuUnits;
    state.activeMemoryBytes += sign * contribution.memoryBytes;
    state.activeEphemeralStorageBytes += sign * contribution.ephemeralStorageBytes;
    state.activePersistentStorageBytes += sign * contribution.persistentStorageBytes;

    for (const [denom, rate] of contribution.rateByDenom) {
      if (!isTrackedDenom(denom)) {
        this.#logger.warn({ event: "NETWORK_STATS_UNKNOWN_SPEND_DENOM", denom, height, rate: decToString(rate) });
        continue;
      }
      state[TRACKED_DENOMS[denom].rate] += BigInt(sign) * rate;
    }
  }

  #accrueSpend(state: RunningNetworkState): void {
    for (const { rate, spent } of Object.values(TRACKED_DENOMS)) {
      state[spent] += state[rate];
    }
  }

  /** The closing day's snapshot is the state as of the last aggregated block, which may belong to a previous batch. */
  async #closeDay(tx: ChainTransaction, state: RunningNetworkState, options: NetworkWriteOptions): Promise<void> {
    const date = utcDay(state.lastAggregatedAt);
    const [previous] = await tx.select().from(NetworkRollups).orderBy(desc(NetworkRollups.date)).limit(1);
    const previousTotals = {
      totalLeaseCount: previous?.totalLeaseCount ?? 0,
      totalUaktSpent: previous ? decFromString(previous.totalUaktSpent) : 0n,
      totalUusdcSpent: previous ? decFromString(previous.totalUusdcSpent) : 0n,
      totalUactSpent: previous ? decFromString(previous.totalUactSpent) : 0n
    };

    await tx
      .insert(NetworkRollups)
      .values({
        date,
        closeHeight: state.lastAggregatedHeight,
        closeAt: state.lastAggregatedAt,
        activeLeaseCount: state.activeLeaseCount,
        totalLeaseCount: state.totalLeaseCount,
        totalTxCount: state.totalTxCount,
        dailyLeaseCount: state.totalLeaseCount - previousTotals.totalLeaseCount,
        activeProviderCount: options.providerCountFrozen ? state.activeProviderCount : await this.#countProviders(tx, state.lastAggregatedHeight),
        activeCpuUnits: state.activeCpuUnits,
        activeGpuUnits: state.activeGpuUnits,
        activeMemoryBytes: state.activeMemoryBytes,
        activeEphemeralStorageBytes: state.activeEphemeralStorageBytes,
        activePersistentStorageBytes: state.activePersistentStorageBytes,
        totalUaktSpent: decToString(state.totalUaktSpent),
        totalUusdcSpent: decToString(state.totalUusdcSpent),
        totalUactSpent: decToString(state.totalUactSpent),
        dailyUaktSpent: decToString(state.totalUaktSpent - previousTotals.totalUaktSpent),
        dailyUusdcSpent: decToString(state.totalUusdcSpent - previousTotals.totalUusdcSpent),
        dailyUactSpent: decToString(state.totalUactSpent - previousTotals.totalUactSpent)
      })
      .onConflictDoNothing();

    await this.#dayCloseUsd.recompute(tx, date);
    await tx
      .delete(NetworkBlockTotals)
      .where(lt(NetworkBlockTotals.datetime, new Date(Date.parse(`${date}T00:00:00.000Z`) + DAY_MS - BLOCK_TOTALS_RETENTION_MS)));
  }

  async #saveBlockTotals(tx: ChainTransaction, blockTotals: (typeof NetworkBlockTotals.$inferInsert)[]): Promise<void> {
    for (const rows of chunk(blockTotals, INSERT_CHUNK_SIZE)) {
      await tx.insert(NetworkBlockTotals).values(rows).onConflictDoNothing();
    }
  }

  async #countProviders(tx: ChainTransaction, atHeight?: number): Promise<number> {
    const [row] = await tx
      .select({ value: count() })
      .from(Providers)
      .where(
        atHeight === undefined
          ? isNull(Providers.deletedHeight)
          : and(lte(Providers.createdHeight, atHeight), or(isNull(Providers.deletedHeight), gt(Providers.deletedHeight, atHeight)))
      );
    return row.value;
  }

  async #flushState(tx: ChainTransaction, state: RunningNetworkState): Promise<void> {
    await tx
      .update(NetworkState)
      .set({
        lastAggregatedHeight: state.lastAggregatedHeight,
        lastAggregatedAt: state.lastAggregatedAt,
        activeLeaseCount: state.activeLeaseCount,
        totalLeaseCount: state.totalLeaseCount,
        totalTxCount: state.totalTxCount,
        activeProviderCount: state.activeProviderCount,
        activeCpuUnits: state.activeCpuUnits,
        activeGpuUnits: state.activeGpuUnits,
        activeMemoryBytes: state.activeMemoryBytes,
        activeEphemeralStorageBytes: state.activeEphemeralStorageBytes,
        activePersistentStorageBytes: state.activePersistentStorageBytes,
        totalUaktSpent: decToString(state.totalUaktSpent),
        totalUusdcSpent: decToString(state.totalUusdcSpent),
        totalUactSpent: decToString(state.totalUactSpent),
        activeUaktRate: decToString(state.activeUaktRate),
        activeUusdcRate: decToString(state.activeUusdcRate),
        activeUactRate: decToString(state.activeUactRate)
      })
      .where(eq(NetworkState.id, SINGLETON_ID));
  }
}

function toBlockTotals(state: RunningNetworkState): typeof NetworkBlockTotals.$inferInsert {
  return {
    height: state.lastAggregatedHeight,
    datetime: state.lastAggregatedAt,
    activeLeaseCount: state.activeLeaseCount,
    totalLeaseCount: state.totalLeaseCount,
    totalTxCount: state.totalTxCount,
    activeCpuUnits: state.activeCpuUnits,
    activeGpuUnits: state.activeGpuUnits,
    activeMemoryBytes: state.activeMemoryBytes,
    activeEphemeralStorageBytes: state.activeEphemeralStorageBytes,
    activePersistentStorageBytes: state.activePersistentStorageBytes,
    totalUaktSpent: decToString(state.totalUaktSpent),
    totalUusdcSpent: decToString(state.totalUusdcSpent),
    totalUactSpent: decToString(state.totalUactSpent)
  };
}

function mergeInto(target: Map<bigint, NetworkContribution>, source: Map<bigint, NetworkContribution>): void {
  for (const [height, contribution] of source) {
    const entry = target.get(height) ?? emptyContribution();
    addContribution(entry, contribution);
    if (isEmptyContribution(entry)) {
      target.delete(height);
    } else {
      target.set(height, entry);
    }
  }
}
