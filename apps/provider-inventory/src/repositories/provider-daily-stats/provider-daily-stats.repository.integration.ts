import "@src/providers";

import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import type { ProviderDaySummary } from "@src/domain/provider-day-summary/provider-day-summary";
import { providerDailyStats, providerGpuDailyStats } from "@src/model-schemas/provider-daily-stats/provider-daily-stats.schema";
import { providerInventory } from "@src/model-schemas/provider-inventory/provider-inventory.schema";
import { DRIZZLE_DB } from "@src/providers/drizzle.provider";
import type { ClusterState } from "@src/types/inventory";
import type { ProviderDayRecord } from "./provider-daily-stats.repository";
import { ProviderDailyStatsRepository } from "./provider-daily-stats.repository";

const MINUTE_IN_MS = 60 * 1000;
const ZERO_TOTALS = { cpu: 0n, gpu: 0n, memory: 0n, ephemeralStorage: 0n, persistentStorage: 0n };

describe(ProviderDailyStatsRepository.name, () => {
  describe("findProvidersToRecord", () => {
    it("returns the inventory of every provider whose stream was confirmed since the streamer started", async () => {
      const { repository, db } = setup();
      const inventory: ClusterState = { leaseCount: 3, nodes: [] };
      await db.insert(providerInventory).values([
        { owner: "akash1live", hostUri: "https://live:8443", isOnline: true, isOnlineSince: new Date(), inventory },
        { owner: "akash1unconfirmed", hostUri: "https://unconfirmed:8443", isOnline: true, isOnlineSince: null },
        { owner: "akash1offline", hostUri: "https://offline:8443", isOnline: false, isOnlineSince: null }
      ]);

      const providers = await repository.findProvidersToRecord();

      expect(providers).toEqual([{ owner: "akash1live", hostUri: "https://live:8443", inventory }]);
    });
  });

  describe("recordDay", () => {
    it("stores the day's summary of each provider", async () => {
      const { repository, db } = setup();
      const recordedAt = new Date("2026-03-01T10:00:00.000Z");

      await repository.recordDay({
        date: "2026-03-01",
        recordedAt,
        providers: [
          createRecord({
            owner: "akash1a",
            hostUri: "https://a:8443",
            active: { cpu: 1000n, gpu: 1n, memory: 2n, ephemeralStorage: 3n, persistentStorage: 4n },
            pending: { cpu: 500n, gpu: 0n, memory: 5n, ephemeralStorage: 6n, persistentStorage: 7n },
            available: { cpu: 9_000n, gpu: 3n, memory: 10_000_000_000_000n, ephemeralStorage: 8n, persistentStorage: 9n },
            leaseCount: 4,
            deploymentCount: 3,
            nodeCount: 2,
            gpuNodeCount: 1,
            gpus: [{ vendor: "nvidia", model: "h100", nodeCount: 1, totalGpus: 4, leasedGpus: 1.5 }]
          })
        ]
      });

      expect(await db.select().from(providerDailyStats)).toEqual([
        {
          date: "2026-03-01",
          owner: "akash1a",
          hostUri: "https://a:8443",
          lastSeenAt: recordedAt,
          activeCpu: 1000n,
          activeGpu: 1n,
          activeMemory: 2n,
          activeEphemeralStorage: 3n,
          activePersistentStorage: 4n,
          pendingCpu: 500n,
          pendingGpu: 0n,
          pendingMemory: 5n,
          pendingEphemeralStorage: 6n,
          pendingPersistentStorage: 7n,
          availableCpu: 9_000n,
          availableGpu: 3n,
          availableMemory: 10_000_000_000_000n,
          availableEphemeralStorage: 8n,
          availablePersistentStorage: 9n,
          leaseCount: 4,
          deploymentCount: 3,
          nodeCount: 2,
          gpuNodeCount: 1
        }
      ]);
      expect(await db.select().from(providerGpuDailyStats)).toEqual([
        { date: "2026-03-01", owner: "akash1a", vendor: "nvidia", model: "h100", nodeCount: 1, totalGpus: 4, leasedGpus: 1.5 }
      ]);
    });

    it("overwrites what was recorded earlier the same day, so the day keeps its last values", async () => {
      const { repository, db } = setup();
      const laterAt = new Date("2026-03-01T23:45:00.000Z");
      await repository.recordDay({
        date: "2026-03-01",
        recordedAt: new Date("2026-03-01T10:00:00.000Z"),
        providers: [createRecord({ owner: "akash1a", hostUri: "https://old:8443", leaseCount: 1 })]
      });

      await repository.recordDay({
        date: "2026-03-01",
        recordedAt: laterAt,
        providers: [createRecord({ owner: "akash1a", hostUri: "https://new:8443", leaseCount: 9 })]
      });

      const rows = await db.select().from(providerDailyStats);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ hostUri: "https://new:8443", leaseCount: 9, lastSeenAt: laterAt });
    });

    it("replaces the provider's gpu models for the day without touching other days or providers", async () => {
      const { repository, db } = setup();
      const a100 = { vendor: "nvidia", model: "a100", nodeCount: 1, totalGpus: 8, leasedGpus: 2 };
      const t4 = { vendor: "nvidia", model: "t4", nodeCount: 1, totalGpus: 1, leasedGpus: 0 };
      await repository.recordDay({
        date: "2026-02-28",
        recordedAt: new Date("2026-02-28T12:00:00Z"),
        providers: [createRecord({ owner: "akash1a", gpus: [a100] })]
      });
      await repository.recordDay({
        date: "2026-03-01",
        recordedAt: new Date("2026-03-01T10:00:00Z"),
        providers: [createRecord({ owner: "akash1a", gpus: [a100, t4] }), createRecord({ owner: "akash1b", gpus: [t4] })]
      });

      await repository.recordDay({
        date: "2026-03-01",
        recordedAt: new Date("2026-03-01T11:00:00Z"),
        providers: [createRecord({ owner: "akash1a", gpus: [t4] })]
      });

      const rows = await db.select().from(providerGpuDailyStats);
      expect(rows.map(({ date, owner, model }) => `${date} ${owner} ${model}`).toSorted()).toEqual([
        "2026-02-28 akash1a a100",
        "2026-03-01 akash1a t4",
        "2026-03-01 akash1b t4"
      ]);
    });

    it("keeps the earlier days of a provider", async () => {
      const { repository, db } = setup();
      await repository.recordDay({ date: "2026-02-28", recordedAt: new Date("2026-02-28T12:00:00Z"), providers: [createRecord({ owner: "akash1a" })] });

      await repository.recordDay({ date: "2026-03-01", recordedAt: new Date("2026-03-01T12:00:00Z"), providers: [createRecord({ owner: "akash1a" })] });

      const rows = await db.select({ date: providerDailyStats.date }).from(providerDailyStats);
      expect(rows.map(row => row.date).toSorted()).toEqual(["2026-02-28", "2026-03-01"]);
    });

    it("records nothing when no provider is online", async () => {
      const { repository, db } = setup();

      await repository.recordDay({ date: "2026-03-01", recordedAt: new Date(), providers: [] });

      expect(await db.select().from(providerDailyStats)).toEqual([]);
    });
  });

  describe("insertMissingDays", () => {
    it("stores each provider's day with its own last seen time and gpu models", async () => {
      const { repository, db } = setup();
      const lastSeenAt = new Date("2026-03-01T21:15:00.000Z");

      const insertedCount = await repository.insertMissingDays({
        date: "2026-03-01",
        providers: [
          {
            ...createRecord({
              owner: "akash1a",
              available: { ...ZERO_TOTALS, cpu: 9000n },
              gpus: [{ vendor: "nvidia", model: "t4", nodeCount: 1, totalGpus: 2, leasedGpus: 0.5 }]
            }),
            lastSeenAt
          }
        ]
      });

      expect(insertedCount).toBe(1);
      expect(
        await db
          .select({ owner: providerDailyStats.owner, lastSeenAt: providerDailyStats.lastSeenAt, availableCpu: providerDailyStats.availableCpu })
          .from(providerDailyStats)
      ).toEqual([{ owner: "akash1a", lastSeenAt, availableCpu: 9000n }]);
      expect(await db.select().from(providerGpuDailyStats)).toEqual([
        { date: "2026-03-01", owner: "akash1a", vendor: "nvidia", model: "t4", nodeCount: 1, totalGpus: 2, leasedGpus: 0.5 }
      ]);
    });

    it("keeps a provider's stored day and its gpu models, and counts only the days it added", async () => {
      const { repository, db } = setup();
      await seedDay(db, { date: "2026-03-01", owner: "akash1stored", availableCpu: 1n }, [
        { vendor: "amd", model: "mi300x", nodeCount: 1, totalGpus: 8, leasedGpus: 8 }
      ]);
      await seedDay(db, { date: "2026-02-28", owner: "akash1new", availableCpu: 2n });

      const insertedCount = await repository.insertMissingDays({
        date: "2026-03-01",
        providers: ["akash1stored", "akash1new"].map(owner => ({
          ...createRecord({
            owner,
            available: { ...ZERO_TOTALS, cpu: 3n },
            gpus: [{ vendor: "nvidia", model: "t4", nodeCount: 1, totalGpus: 1, leasedGpus: 1 }]
          }),
          lastSeenAt: new Date("2026-03-01T12:00:00.000Z")
        }))
      });

      expect(insertedCount).toBe(1);
      expect(
        await db
          .select({ date: providerDailyStats.date, owner: providerDailyStats.owner, availableCpu: providerDailyStats.availableCpu })
          .from(providerDailyStats)
          .orderBy(providerDailyStats.date, providerDailyStats.owner)
      ).toEqual([
        { date: "2026-02-28", owner: "akash1new", availableCpu: 2n },
        { date: "2026-03-01", owner: "akash1new", availableCpu: 3n },
        { date: "2026-03-01", owner: "akash1stored", availableCpu: 1n }
      ]);
      expect(
        await db
          .select({ owner: providerGpuDailyStats.owner, model: providerGpuDailyStats.model })
          .from(providerGpuDailyStats)
          .orderBy(providerGpuDailyStats.owner)
      ).toEqual([
        { owner: "akash1new", model: "t4" },
        { owner: "akash1stored", model: "mi300x" }
      ]);
    });

    it("adds nothing when given no provider", async () => {
      const { repository, db } = setup();

      expect(await repository.insertMissingDays({ date: "2026-03-01", providers: [] })).toBe(0);
      expect(await db.select().from(providerDailyStats)).toEqual([]);
    });
  });

  describe("countRecordedProviders", () => {
    it("counts the given providers already stored for the day", async () => {
      const { repository, db } = setup();
      await seedDay(db, { date: "2026-03-01", owner: "akash1a" });
      await seedDay(db, { date: "2026-03-01", owner: "akash1b" });
      await seedDay(db, { date: "2026-02-28", owner: "akash1c" });

      expect(await repository.countRecordedProviders({ date: "2026-03-01", owners: ["akash1a", "akash1c", "akash1d"] })).toBe(1);
    });

    it("counts nothing when given no provider", async () => {
      const { repository } = setup();

      expect(await repository.countRecordedProviders({ date: "2026-03-01", owners: [] })).toBe(0);
    });
  });

  describe("findProviderDailyTotals", () => {
    it("sums every provider's resources per day within the window", async () => {
      const { repository, db } = setup();
      await seedDay(db, { date: "2026-02-28", owner: "akash1a", activeCpu: 1n });
      await seedDay(db, {
        date: "2026-03-01",
        owner: "akash1a",
        activeCpu: 1000n,
        pendingCpu: 100n,
        availableCpu: 9000n,
        activeGpu: 1n,
        pendingGpu: 1n,
        availableGpu: 2n,
        activeMemory: 10n,
        pendingMemory: 20n,
        availableMemory: 30n,
        activeEphemeralStorage: 40n,
        pendingEphemeralStorage: 50n,
        availableEphemeralStorage: 60n,
        activePersistentStorage: 70n,
        pendingPersistentStorage: 80n,
        availablePersistentStorage: 90n,
        nodeCount: 3,
        gpuNodeCount: 1,
        leaseCount: 5,
        deploymentCount: 4
      });
      await seedDay(db, {
        date: "2026-03-01",
        owner: "akash1b",
        activeCpu: 2000n,
        availableMemory: 10_000_000_000_000_000n,
        nodeCount: 1,
        leaseCount: 2,
        deploymentCount: 2
      });
      await seedDay(db, { date: "2026-03-02", owner: "akash1a", activeCpu: 1n });

      const totals = await repository.findProviderDailyTotals({ from: "2026-03-01", to: "2026-03-01" });

      expect(totals).toEqual([
        {
          date: "2026-03-01",
          providerCount: 2,
          nodeCount: 4,
          gpuNodeCount: 1,
          leaseCount: 7,
          deploymentCount: 6,
          cpu: { active: 3000, pending: 100, available: 9000 },
          gpu: { active: 1, pending: 1, available: 2 },
          memory: { active: 10, pending: 20, available: 10_000_000_000_000_030 },
          ephemeralStorage: { active: 40, pending: 50, available: 60 },
          persistentStorage: { active: 70, pending: 80, available: 90 }
        }
      ]);
    });

    it("sums days whose totals exceed the bigint and integer columns they come from", async () => {
      const { repository, db } = setup();
      const largest = 9_223_372_036_854_775_807n;
      const manyNodes = 2_000_000_000;
      await seedDay(db, {
        date: "2026-03-01",
        owner: "akash1a",
        availableMemory: largest,
        nodeCount: manyNodes,
        leaseCount: manyNodes,
        deploymentCount: manyNodes,
        gpuNodeCount: manyNodes
      });
      await seedDay(db, {
        date: "2026-03-01",
        owner: "akash1b",
        availableMemory: largest,
        nodeCount: manyNodes,
        leaseCount: manyNodes,
        deploymentCount: manyNodes,
        gpuNodeCount: manyNodes
      });

      const [day] = await repository.findProviderDailyTotals({ from: "2026-03-01", to: "2026-03-01" });

      expect(day).toMatchObject({
        nodeCount: 4_000_000_000,
        gpuNodeCount: 4_000_000_000,
        leaseCount: 4_000_000_000,
        deploymentCount: 4_000_000_000,
        memory: { available: Number(largest * 2n) }
      });
    });

    it("returns the days in order", async () => {
      const { repository, db } = setup();
      await seedDay(db, { date: "2026-03-02", owner: "akash1a" });
      await seedDay(db, { date: "2026-03-01", owner: "akash1a" });

      const totals = await repository.findProviderDailyTotals({ from: "2026-03-01", to: "2026-03-02" });

      expect(totals.map(day => day.date)).toEqual(["2026-03-01", "2026-03-02"]);
    });

    it("counts two owners on one host once, keeping the owner seen last", async () => {
      const { repository, db } = setup();
      await seedDay(db, {
        date: "2026-03-01",
        owner: "akash1old",
        hostUri: "https://shared:8443",
        lastSeenAt: new Date("2026-03-01T08:00:00Z"),
        activeCpu: 1n
      });
      await seedDay(db, {
        date: "2026-03-01",
        owner: "akash1new",
        hostUri: "https://shared:8443",
        lastSeenAt: new Date("2026-03-01T20:00:00Z"),
        activeCpu: 2n
      });

      const [day] = await repository.findProviderDailyTotals({ from: "2026-03-01", to: "2026-03-01" });

      expect(day).toMatchObject({ providerCount: 1, cpu: { active: 2 } });
    });

    it("leaves out a provider last seen too long before the day ended when asked for a grace period", async () => {
      const { repository, db } = setup();
      await seedDay(db, { date: "2026-03-01", owner: "akash1late", lastSeenAt: new Date("2026-03-01T21:01:00Z"), activeCpu: 1n });
      await seedDay(db, { date: "2026-03-01", owner: "akash1early", lastSeenAt: new Date("2026-03-01T20:59:00Z"), activeCpu: 2n });

      const [day] = await repository.findProviderDailyTotals({ from: "2026-03-01", to: "2026-03-01", dayEndGraceMinutes: 180 });

      expect(day).toMatchObject({ providerCount: 1, cpu: { active: 1 } });
    });

    it("measures today's grace period from now", async () => {
      const { repository, db } = setup();
      const today = new Date().toISOString().slice(0, 10);
      await seedDay(db, { date: today, owner: "akash1recent", lastSeenAt: new Date(Date.now() - 5 * MINUTE_IN_MS), activeCpu: 1n });
      await seedDay(db, { date: today, owner: "akash1stale", lastSeenAt: new Date(Date.now() - 30 * MINUTE_IN_MS), activeCpu: 2n });

      const [day] = await repository.findProviderDailyTotals({ from: today, to: today, dayEndGraceMinutes: 15 });

      expect(day).toMatchObject({ providerCount: 1, cpu: { active: 1 } });
    });

    it("counts only providers with a gpu node when asked to", async () => {
      const { repository, db } = setup();
      await seedDay(db, { date: "2026-03-01", owner: "akash1gpu", gpuNodeCount: 2, activeCpu: 1n });
      await seedDay(db, { date: "2026-03-01", owner: "akash1cpu", gpuNodeCount: 0, activeCpu: 2n });

      const [day] = await repository.findProviderDailyTotals({ from: "2026-03-01", to: "2026-03-01", gpuProvidersOnly: true });

      expect(day).toMatchObject({ providerCount: 1, gpuNodeCount: 2, cpu: { active: 1 } });
    });
  });

  describe("findGpuDailyTotals", () => {
    it("sums each gpu model's providers, nodes, gpus and leased gpus per day", async () => {
      const { repository, db } = setup();
      await seedDay(db, { date: "2026-03-01", owner: "akash1a" }, [
        { vendor: "nvidia", model: "h100", nodeCount: 2, totalGpus: 16, leasedGpus: 3.5 },
        { vendor: "nvidia", model: "t4", nodeCount: 1, totalGpus: 1, leasedGpus: 1 }
      ]);
      await seedDay(db, { date: "2026-03-01", owner: "akash1b" }, [{ vendor: "nvidia", model: "h100", nodeCount: 1, totalGpus: 8, leasedGpus: 4.25 }]);
      await seedDay(db, { date: "2026-03-02", owner: "akash1a" }, [{ vendor: "nvidia", model: "h100", nodeCount: 1, totalGpus: 8, leasedGpus: 0 }]);

      const totals = await repository.findGpuDailyTotals({ from: "2026-03-01", to: "2026-03-01" });

      expect(totals).toEqual([
        { date: "2026-03-01", vendor: "nvidia", model: "h100", providerCount: 2, nodeCount: 3, totalGpus: 24, leasedGpus: 8, utilization: 32.29 },
        { date: "2026-03-01", vendor: "nvidia", model: "t4", providerCount: 1, nodeCount: 1, totalGpus: 1, leasedGpus: 1, utilization: 100 }
      ]);
    });

    it("sums gpus beyond the integer columns they come from", async () => {
      const { repository, db } = setup();
      const manyGpus = { vendor: "nvidia", model: "h100", nodeCount: 2_000_000_000, totalGpus: 2_000_000_000, leasedGpus: 2_000_000_000 };
      await seedDay(db, { date: "2026-03-01", owner: "akash1a" }, [manyGpus]);
      await seedDay(db, { date: "2026-03-01", owner: "akash1b" }, [manyGpus]);

      const [model] = await repository.findGpuDailyTotals({ from: "2026-03-01", to: "2026-03-01" });

      expect(model).toMatchObject({ nodeCount: 4_000_000_000, totalGpus: 4_000_000_000, leasedGpus: 4_000_000_000, utilization: 100 });
    });

    it("caps the leased gpus and the utilization at the model's gpus", async () => {
      const { repository, db } = setup();
      await seedDay(db, { date: "2026-03-01", owner: "akash1a" }, [{ vendor: "nvidia", model: "a100", nodeCount: 1, totalGpus: 2, leasedGpus: 3 }]);

      const [model] = await repository.findGpuDailyTotals({ from: "2026-03-01", to: "2026-03-01" });

      expect(model).toMatchObject({ leasedGpus: 2, utilization: 100 });
    });

    it("reports no utilization for a gpu node that does not say which gpus it has", async () => {
      const { repository, db } = setup();
      await seedDay(db, { date: "2026-03-01", owner: "akash1a" }, [{ vendor: "Unknown", model: "Unknown", nodeCount: 1, totalGpus: 0, leasedGpus: 0 }]);

      const [model] = await repository.findGpuDailyTotals({ from: "2026-03-01", to: "2026-03-01" });

      expect(model).toMatchObject({ vendor: "Unknown", model: "Unknown", nodeCount: 1, totalGpus: 0, leasedGpus: 0, utilization: 0 });
    });

    it("filters on vendor and model regardless of case", async () => {
      const { repository, db } = setup();
      await seedDay(db, { date: "2026-03-01", owner: "akash1a" }, [
        { vendor: "nvidia", model: "H100", nodeCount: 1, totalGpus: 8, leasedGpus: 0 },
        { vendor: "nvidia", model: "a100", nodeCount: 1, totalGpus: 8, leasedGpus: 0 },
        { vendor: "amd", model: "h100", nodeCount: 1, totalGpus: 8, leasedGpus: 0 }
      ]);

      const totals = await repository.findGpuDailyTotals({ from: "2026-03-01", to: "2026-03-01", vendor: "NVIDIA", model: "h100" });

      expect(totals.map(({ vendor, model }) => `${vendor}/${model}`)).toEqual(["nvidia/H100"]);
    });

    it("counts two owners on one host once, keeping the owner seen last", async () => {
      const { repository, db } = setup();
      const h100 = { vendor: "nvidia", model: "h100", nodeCount: 1, totalGpus: 8, leasedGpus: 0 };
      await seedDay(db, { date: "2026-03-01", owner: "akash1old", hostUri: "https://shared:8443", lastSeenAt: new Date("2026-03-01T08:00:00Z") }, [
        { ...h100, totalGpus: 4 }
      ]);
      await seedDay(db, { date: "2026-03-01", owner: "akash1new", hostUri: "https://shared:8443", lastSeenAt: new Date("2026-03-01T20:00:00Z") }, [h100]);

      const [model] = await repository.findGpuDailyTotals({ from: "2026-03-01", to: "2026-03-01" });

      expect(model).toMatchObject({ providerCount: 1, totalGpus: 8 });
    });

    it("leaves out a provider last seen too long before the day ended when asked for a grace period", async () => {
      const { repository, db } = setup();
      const h100 = { vendor: "nvidia", model: "h100", nodeCount: 1, totalGpus: 8, leasedGpus: 0 };
      await seedDay(db, { date: "2026-03-01", owner: "akash1late", lastSeenAt: new Date("2026-03-01T23:00:00Z") }, [h100]);
      await seedDay(db, { date: "2026-03-01", owner: "akash1early", lastSeenAt: new Date("2026-03-01T12:00:00Z") }, [h100]);

      const [model] = await repository.findGpuDailyTotals({ from: "2026-03-01", to: "2026-03-01", dayEndGraceMinutes: 180 });

      expect(model).toMatchObject({ providerCount: 1, totalGpus: 8 });
    });
  });

  function setup() {
    return {
      repository: container.resolve(ProviderDailyStatsRepository),
      db: container.resolve<PostgresJsDatabase>(DRIZZLE_DB)
    };
  }
});

async function seedDay(
  db: PostgresJsDatabase,
  input: Partial<typeof providerDailyStats.$inferInsert> & { date: string; owner: string },
  gpus: Omit<typeof providerGpuDailyStats.$inferInsert, "date" | "owner">[] = []
): Promise<void> {
  await db.insert(providerDailyStats).values({
    hostUri: `https://${input.owner}:8443`,
    lastSeenAt: new Date(`${input.date}T23:50:00.000Z`),
    ...input
  });
  if (gpus.length > 0) {
    await db.insert(providerGpuDailyStats).values(gpus.map(gpu => ({ date: input.date, owner: input.owner, ...gpu })));
  }
}

function createRecord(overrides: Partial<ProviderDaySummary> & { owner: string; hostUri?: string }): ProviderDayRecord {
  return {
    hostUri: `https://${overrides.owner}:8443`,
    active: ZERO_TOTALS,
    pending: ZERO_TOTALS,
    available: ZERO_TOTALS,
    leaseCount: 0,
    deploymentCount: 0,
    nodeCount: 0,
    gpuNodeCount: 0,
    gpus: [],
    ...overrides
  };
}
