import { and, count, eq, getTableColumns, inArray, isNotNull, sql as drizzleSql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import type { ProviderDaySummary } from "@src/domain/provider-day-summary/provider-day-summary";
import { providerDailyStats, providerGpuDailyStats } from "@src/model-schemas/provider-daily-stats/provider-daily-stats.schema";
import { providerInventory } from "@src/model-schemas/provider-inventory/provider-inventory.schema";
import { type Database, PG_CLIENT } from "@src/providers/postgres.provider";
import type { ClusterState } from "@src/types/inventory";
import { DbDriver } from "../db-driver/db-driver";

export interface ProviderToRecord {
  owner: string;
  hostUri: string;
  inventory: ClusterState;
}

export interface ProviderDayRecord extends ProviderDaySummary {
  owner: string;
  hostUri: string;
}

export interface SeenProviderDayRecord extends ProviderDayRecord {
  lastSeenAt: Date;
}

export interface DailyStatsFilter {
  /** First UTC day, inclusive, as YYYY-MM-DD. */
  from: string;
  /** Last UTC day, inclusive, as YYYY-MM-DD. */
  to: string;
  /** Counts a provider on a day only when it was last seen at most this many minutes before that day ended, or before now for today. */
  dayEndGraceMinutes?: number;
}

export interface ResourceUsage {
  active: number;
  pending: number;
  available: number;
}

export interface ProviderDailyTotals {
  date: string;
  providerCount: number;
  nodeCount: number;
  gpuNodeCount: number;
  leaseCount: number;
  deploymentCount: number;
  cpu: ResourceUsage;
  gpu: ResourceUsage;
  memory: ResourceUsage;
  ephemeralStorage: ResourceUsage;
  persistentStorage: ResourceUsage;
}

export interface GpuDailyTotals {
  date: string;
  vendor: string;
  model: string;
  providerCount: number;
  nodeCount: number;
  totalGpus: number;
  leasedGpus: number;
  utilization: number;
}

type ProviderDailyTotalsRow = Omit<ProviderDailyTotals, "cpu" | "gpu" | "memory" | "ephemeralStorage" | "persistentStorage"> &
  Record<`${keyof ResourceUsage}${"Cpu" | "Gpu" | "Memory" | "EphemeralStorage" | "PersistentStorage"}`, number>;

const DAY_KEY_COLUMNS = new Set(["date", "owner"]);
const RECORDED_VALUES = Object.fromEntries(
  Object.entries(getTableColumns(providerDailyStats))
    .filter(([key]) => !DAY_KEY_COLUMNS.has(key))
    .map(([key, column]) => [key, drizzleSql.raw(`excluded."${column.name}"`)])
);

@singleton()
export class ProviderDailyStatsRepository {
  readonly #driver: DbDriver;
  readonly #sql: Database;

  constructor(driver: DbDriver, @inject(PG_CLIENT) sql: Database) {
    this.#driver = driver;
    this.#sql = sql;
  }

  /** Same liveness gate as bid screening, so only rows the streamer has confirmed since its last start are recorded. */
  async findProvidersToRecord(): Promise<ProviderToRecord[]> {
    const rows = await this.#driver
      .getDb()
      .select({ owner: providerInventory.owner, hostUri: providerInventory.hostUri, inventory: providerInventory.inventory })
      .from(providerInventory)
      .where(and(eq(providerInventory.isOnline, true), isNotNull(providerInventory.isOnlineSince)))
      .orderBy(providerInventory.owner);

    return rows.map(row => ({ owner: row.owner, hostUri: row.hostUri, inventory: row.inventory as ClusterState }));
  }

  /** Overwrites the day's rows of the given providers, so the day keeps the last values recorded for it. */
  async recordDay(input: { date: string; recordedAt: Date; providers: ProviderDayRecord[] }): Promise<void> {
    if (input.providers.length === 0) return;

    await this.#driver.transaction(async () => {
      const db = this.#driver.getDb();
      const owners = input.providers.map(provider => provider.owner);

      await db
        .insert(providerDailyStats)
        .values(input.providers.map(provider => toProviderDailyStatsRow(input.date, input.recordedAt, provider)))
        .onConflictDoUpdate({
          target: [providerDailyStats.date, providerDailyStats.owner],
          set: RECORDED_VALUES
        });

      await db.delete(providerGpuDailyStats).where(and(eq(providerGpuDailyStats.date, input.date), inArray(providerGpuDailyStats.owner, owners)));

      const gpuRows = input.providers.flatMap(provider => provider.gpus.map(gpu => ({ date: input.date, owner: provider.owner, ...gpu })));
      if (gpuRows.length > 0) await db.insert(providerGpuDailyStats).values(gpuRows);
    });
  }

  /** Keeps every row already stored for a provider's day, whoever wrote it, and returns how many provider days it added. */
  async insertMissingDays(input: { date: string; providers: SeenProviderDayRecord[] }): Promise<number> {
    if (input.providers.length === 0) return 0;

    return await this.#driver.transaction(async () => {
      const db = this.#driver.getDb();
      const inserted = await db
        .insert(providerDailyStats)
        .values(input.providers.map(provider => toProviderDailyStatsRow(input.date, provider.lastSeenAt, provider)))
        .onConflictDoNothing({ target: [providerDailyStats.date, providerDailyStats.owner] })
        .returning({ owner: providerDailyStats.owner });

      const insertedOwners = new Set(inserted.map(row => row.owner));
      const gpuRows = input.providers
        .filter(provider => insertedOwners.has(provider.owner))
        .flatMap(provider => provider.gpus.map(gpu => ({ date: input.date, owner: provider.owner, ...gpu })));
      if (gpuRows.length > 0) await db.insert(providerGpuDailyStats).values(gpuRows).onConflictDoNothing();

      return inserted.length;
    });
  }

  async countRecordedProviders(input: { date: string; owners: string[] }): Promise<number> {
    if (input.owners.length === 0) return 0;

    const [{ recordedCount }] = await this.#driver
      .getDb()
      .select({ recordedCount: count() })
      .from(providerDailyStats)
      .where(and(eq(providerDailyStats.date, input.date), inArray(providerDailyStats.owner, input.owners)));

    return recordedCount;
  }

  async findProviderDailyTotals(filter: DailyStatsFilter & { gpuProvidersOnly?: boolean }): Promise<ProviderDailyTotals[]> {
    const sql = this.#sql;
    const rows = await sql<ProviderDailyTotalsRow[]>`
      WITH counted AS (${this.#countedProviders(filter)})
      SELECT
        to_char(date, 'YYYY-MM-DD') AS date,
        count(*)::int AS "providerCount",
        sum(node_count)::float8 AS "nodeCount",
        sum(gpu_node_count)::float8 AS "gpuNodeCount",
        sum(lease_count)::float8 AS "leaseCount",
        sum(deployment_count)::float8 AS "deploymentCount",
        sum(active_cpu)::float8 AS "activeCpu",
        sum(pending_cpu)::float8 AS "pendingCpu",
        sum(available_cpu)::float8 AS "availableCpu",
        sum(active_gpu)::float8 AS "activeGpu",
        sum(pending_gpu)::float8 AS "pendingGpu",
        sum(available_gpu)::float8 AS "availableGpu",
        sum(active_memory)::float8 AS "activeMemory",
        sum(pending_memory)::float8 AS "pendingMemory",
        sum(available_memory)::float8 AS "availableMemory",
        sum(active_ephemeral_storage)::float8 AS "activeEphemeralStorage",
        sum(pending_ephemeral_storage)::float8 AS "pendingEphemeralStorage",
        sum(available_ephemeral_storage)::float8 AS "availableEphemeralStorage",
        sum(active_persistent_storage)::float8 AS "activePersistentStorage",
        sum(pending_persistent_storage)::float8 AS "pendingPersistentStorage",
        sum(available_persistent_storage)::float8 AS "availablePersistentStorage"
      FROM counted
      GROUP BY date
      ORDER BY date
    `;

    return rows.map(toProviderDailyTotals);
  }

  /** Legacy parity: leased GPUs are rounded and capped at the total per day and model, never per node. */
  async findGpuDailyTotals(filter: DailyStatsFilter & { vendor?: string; model?: string }): Promise<GpuDailyTotals[]> {
    const sql = this.#sql;
    return await sql<GpuDailyTotals[]>`
      WITH counted AS (${this.#countedProviders(filter)})
      SELECT
        to_char(g.date, 'YYYY-MM-DD') AS date,
        g.vendor,
        g.model,
        count(*)::int AS "providerCount",
        sum(g.node_count)::float8 AS "nodeCount",
        sum(g.total_gpus)::float8 AS "totalGpus",
        LEAST(round(sum(g.leased_gpus)), sum(g.total_gpus))::float8 AS "leasedGpus",
        LEAST(round(COALESCE(sum(g.leased_gpus) * 100.0 / NULLIF(sum(g.total_gpus), 0), 0)::numeric, 2), 100)::float8 AS utilization
      FROM provider_gpu_daily_stats g
      INNER JOIN counted c ON c.date = g.date AND c.owner = g.owner
      WHERE true
        ${filter.vendor === undefined ? sql`` : sql`AND lower(g.vendor) = lower(${filter.vendor})`}
        ${filter.model === undefined ? sql`` : sql`AND lower(g.model) = lower(${filter.model})`}
      GROUP BY g.date, g.vendor, g.model
      ORDER BY g.date, g.vendor, g.model
    `;
  }

  /** One row per host and day, keeping the owner seen last, because two owners on one host are one provider to the legacy readers. */
  #countedProviders(filter: DailyStatsFilter & { gpuProvidersOnly?: boolean }) {
    const sql = this.#sql;
    return sql`
      SELECT DISTINCT ON (date, host_uri) *
      FROM provider_daily_stats
      WHERE date BETWEEN ${filter.from}::date AND ${filter.to}::date
        ${
          filter.dayEndGraceMinutes === undefined
            ? sql``
            : sql`AND last_seen_at >= LEAST((date + 1)::timestamp AT TIME ZONE 'UTC', now()) - make_interval(mins => ${filter.dayEndGraceMinutes}::int)`
        }
        ${filter.gpuProvidersOnly ? sql`AND gpu_node_count > 0` : sql``}
      ORDER BY date, host_uri, last_seen_at DESC, owner
    `;
  }
}

function toProviderDailyStatsRow(date: string, recordedAt: Date, provider: ProviderDayRecord): typeof providerDailyStats.$inferInsert {
  const { active, pending, available } = provider;
  return {
    date,
    owner: provider.owner,
    hostUri: provider.hostUri,
    lastSeenAt: recordedAt,
    activeCpu: active.cpu,
    activeGpu: active.gpu,
    activeMemory: active.memory,
    activeEphemeralStorage: active.ephemeralStorage,
    activePersistentStorage: active.persistentStorage,
    pendingCpu: pending.cpu,
    pendingGpu: pending.gpu,
    pendingMemory: pending.memory,
    pendingEphemeralStorage: pending.ephemeralStorage,
    pendingPersistentStorage: pending.persistentStorage,
    availableCpu: available.cpu,
    availableGpu: available.gpu,
    availableMemory: available.memory,
    availableEphemeralStorage: available.ephemeralStorage,
    availablePersistentStorage: available.persistentStorage,
    leaseCount: provider.leaseCount,
    deploymentCount: provider.deploymentCount,
    nodeCount: provider.nodeCount,
    gpuNodeCount: provider.gpuNodeCount
  };
}

function toProviderDailyTotals(row: ProviderDailyTotalsRow): ProviderDailyTotals {
  return {
    date: row.date,
    providerCount: row.providerCount,
    nodeCount: row.nodeCount,
    gpuNodeCount: row.gpuNodeCount,
    leaseCount: row.leaseCount,
    deploymentCount: row.deploymentCount,
    cpu: { active: row.activeCpu, pending: row.pendingCpu, available: row.availableCpu },
    gpu: { active: row.activeGpu, pending: row.pendingGpu, available: row.availableGpu },
    memory: { active: row.activeMemory, pending: row.pendingMemory, available: row.availableMemory },
    ephemeralStorage: { active: row.activeEphemeralStorage, pending: row.pendingEphemeralStorage, available: row.availableEphemeralStorage },
    persistentStorage: { active: row.activePersistentStorage, pending: row.pendingPersistentStorage, available: row.availablePersistentStorage }
  };
}
