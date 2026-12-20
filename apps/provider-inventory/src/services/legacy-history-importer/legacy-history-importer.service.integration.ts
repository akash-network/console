import "@src/providers";
import "@src/providers/legacy-postgres.provider";

import { asc, eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { container } from "tsyringe";
import { afterAll, describe, expect, it } from "vitest";

import { summarizeProviderDay } from "@src/domain/provider-day-summary/provider-day-summary";
import type { LegacyHistoryImportArgs } from "@src/lib/legacy-history-import-args/legacy-history-import-args";
import { providerDailyStats, providerGpuDailyStats } from "@src/model-schemas/provider-daily-stats/provider-daily-stats.schema";
import { DRIZZLE_DB } from "@src/providers/drizzle.provider";
import { LEGACY_PG_CLIENT } from "@src/providers/legacy-postgres.provider";
import { ProviderDailyStatsRepository } from "@src/repositories/provider-daily-stats/provider-daily-stats.repository";
import { LegacyHistoryImporterService } from "./legacy-history-importer.service";

import { createLegacyProviderSnapshotTables, seedLegacyProvider, seedLegacySnapshot } from "@test/seeders/legacy-provider-snapshot.seeder";

process.env.LEGACY_POSTGRES_DB_URI = process.env.PROVIDER_INVENTORY_POSTGRES_URL;
const legacySeeder = postgres(process.env.PROVIDER_INVENTORY_POSTGRES_URL!, { max: 1, onnotice: () => undefined });

describe(LegacyHistoryImporterService.name, () => {
  afterAll(async () => {
    await legacySeeder.end();
    await container.resolve(LEGACY_PG_CLIENT).end();
  });

  describe("import", () => {
    it("imports each provider's last successful snapshot of the day", async () => {
      const { importer, db } = await setup();
      await seedLegacyProvider(legacySeeder, { owner: "akash1a", hostUri: "https://a.example.com:8443" });
      await seedLegacySnapshot(legacySeeder, {
        owner: "akash1a",
        checkDate: new Date("2026-03-01T10:00:00.000Z"),
        isLastSuccessOfDay: false,
        availableCPU: 1n
      });
      await seedLegacySnapshot(legacySeeder, {
        owner: "akash1a",
        checkDate: new Date("2026-03-01T22:00:00.000Z"),
        leaseCount: 4,
        deploymentCount: 3,
        activeCPU: 1000n,
        activeGPU: 1n,
        activeMemory: 2n,
        activeEphemeralStorage: 3n,
        activePersistentStorage: 4n,
        pendingCPU: 500n,
        pendingGPU: 0n,
        pendingMemory: 5n,
        pendingEphemeralStorage: 6n,
        pendingPersistentStorage: null,
        availableCPU: 9000n,
        availableGPU: 3n,
        availableMemory: 10_000_000_000_000n,
        availableEphemeralStorage: 8n,
        availablePersistentStorage: 9n,
        nodes: [{ gpuAllocatable: 0n, gpuAllocated: 0n }]
      });
      await seedLegacySnapshot(legacySeeder, { owner: "akash1a", checkDate: new Date("2026-03-01T23:30:00.000Z"), isOnline: false, isLastSuccessOfDay: false });
      await seedLegacySnapshot(legacySeeder, { owner: "akash1a", checkDate: new Date("2026-03-02T22:00:00.000Z"), availableCPU: 2n });

      await importer.import(createArgs({ from: "2026-03-01", to: "2026-03-01" }));

      expect(await db.select().from(providerDailyStats)).toEqual([
        {
          date: "2026-03-01",
          owner: "akash1a",
          hostUri: "https://a.example.com:8443",
          lastSeenAt: new Date("2026-03-01T22:00:00.000Z"),
          activeCpu: 1000n,
          activeGpu: 1n,
          activeMemory: 2n,
          activeEphemeralStorage: 3n,
          activePersistentStorage: 4n,
          pendingCpu: 500n,
          pendingGpu: 0n,
          pendingMemory: 5n,
          pendingEphemeralStorage: 6n,
          pendingPersistentStorage: 0n,
          availableCpu: 9000n,
          availableGpu: 3n,
          availableMemory: 10_000_000_000_000n,
          availableEphemeralStorage: 8n,
          availablePersistentStorage: 9n,
          leaseCount: 4,
          deploymentCount: 3,
          nodeCount: 1,
          gpuNodeCount: 0
        }
      ]);
    });

    it("bounds each day at utc midnight", async () => {
      const { importer, db } = await setup();
      await seedLegacyProvider(legacySeeder, { owner: "akash1a" });
      await seedLegacySnapshot(legacySeeder, { owner: "akash1a", checkDate: new Date("2026-02-28T23:59:59.999Z"), availableCPU: 1n });
      await seedLegacySnapshot(legacySeeder, { owner: "akash1a", checkDate: new Date("2026-03-01T00:00:00.000Z"), availableCPU: 2n });
      await seedLegacySnapshot(legacySeeder, { owner: "akash1a", checkDate: new Date("2026-03-01T23:59:59.999Z"), availableCPU: 3n });
      await seedLegacySnapshot(legacySeeder, { owner: "akash1a", checkDate: new Date("2026-03-02T00:00:00.000Z"), availableCPU: 4n });

      await importer.import(createArgs({ from: "2026-03-01", to: "2026-03-01" }));

      expect(await selectDays(db)).toEqual([{ date: "2026-03-01", owner: "akash1a", availableCpu: 3n }]);
    });

    it("leaves out a snapshot whose provider the legacy provider table does not hold", async () => {
      const { importer, db } = await setup();
      await seedLegacyProvider(legacySeeder, { owner: "akash1known" });
      await seedLegacySnapshot(legacySeeder, { owner: "akash1known", checkDate: new Date("2026-03-01T12:00:00.000Z"), availableCPU: 1n });
      await seedLegacySnapshot(legacySeeder, { owner: "akash1unknown", checkDate: new Date("2026-03-01T12:00:00.000Z"), availableCPU: 2n });

      await importer.import(createArgs({ from: "2026-03-01", to: "2026-03-01" }));

      expect(await selectDays(db)).toEqual([{ date: "2026-03-01", owner: "akash1known", availableCpu: 1n }]);
    });

    it("splits each gpu node's allocated gpus over its gpus as the daily stats recorder does", async () => {
      const { importer, db } = await setup();
      await seedLegacyProvider(legacySeeder, { owner: "akash1gpu" });
      await seedLegacySnapshot(legacySeeder, {
        owner: "akash1gpu",
        checkDate: new Date("2026-03-01T12:00:00.000Z"),
        nodes: [
          {
            gpuAllocatable: 3n,
            gpuAllocated: 1n,
            gpus: [
              { vendor: "nvidia", name: "a100" },
              { vendor: "nvidia", name: "a100" },
              { vendor: "nvidia", name: "h100" }
            ]
          },
          { gpuAllocatable: 1n, gpuAllocated: 1n, gpus: [{ vendor: "nvidia", name: "h100" }] },
          { gpuAllocatable: 2n, gpuAllocated: 2n },
          { gpuAllocatable: 0n, gpuAllocated: 0n, gpus: [{ vendor: "nvidia", name: "t4" }] }
        ]
      });

      await importer.import(createArgs({ from: "2026-03-01", to: "2026-03-01" }));

      expect(await db.select().from(providerGpuDailyStats).orderBy(asc(providerGpuDailyStats.vendor), asc(providerGpuDailyStats.model))).toEqual([
        { date: "2026-03-01", owner: "akash1gpu", vendor: "Unknown", model: "Unknown", nodeCount: 1, totalGpus: 0, leasedGpus: 0 },
        { date: "2026-03-01", owner: "akash1gpu", vendor: "nvidia", model: "a100", nodeCount: 1, totalGpus: 2, leasedGpus: 2 / 3 },
        { date: "2026-03-01", owner: "akash1gpu", vendor: "nvidia", model: "h100", nodeCount: 2, totalGpus: 2, leasedGpus: 1 / 3 + 1 }
      ]);
      expect(await db.select({ nodeCount: providerDailyStats.nodeCount, gpuNodeCount: providerDailyStats.gpuNodeCount }).from(providerDailyStats)).toEqual([
        { nodeCount: 4, gpuNodeCount: 3 }
      ]);
    });

    it("imports every provider of a day across several pages", async () => {
      const { importer, db } = await setup();
      for (const owner of ["akash1a", "akash1b", "akash1c"]) {
        await seedLegacyProvider(legacySeeder, { owner });
        await seedLegacySnapshot(legacySeeder, { owner, checkDate: new Date("2026-03-01T12:00:00.000Z"), availableCPU: 1n });
      }

      const report = await importer.import(createArgs({ from: "2026-03-01", to: "2026-03-01", batchSize: 2 }));

      expect((await selectDays(db)).map(row => row.owner)).toEqual(["akash1a", "akash1b", "akash1c"]);
      expect(report).toMatchObject({ foundCount: 3, importedCount: 3 });
    });

    it("starts from the legacy history's first day when given no first day", async () => {
      const { importer, db } = await setup();
      await seedLegacyProvider(legacySeeder, { owner: "akash1a" });
      await seedLegacySnapshot(legacySeeder, { owner: "akash1a", checkDate: new Date("2026-02-27T08:00:00.000Z"), isLastSuccessOfDay: false });
      await seedLegacySnapshot(legacySeeder, { owner: "akash1a", checkDate: new Date("2026-02-28T12:00:00.000Z"), availableCPU: 1n });
      await seedLegacySnapshot(legacySeeder, { owner: "akash1a", checkDate: new Date("2026-03-01T12:00:00.000Z"), availableCPU: 2n });

      const report = await importer.import(createArgs({ to: "2026-03-01" }));

      expect(report).toMatchObject({ from: "2026-02-28", dayCount: 2 });
      expect(await selectDays(db)).toEqual([
        { date: "2026-02-28", owner: "akash1a", availableCpu: 1n },
        { date: "2026-03-01", owner: "akash1a", availableCpu: 2n }
      ]);
    });

    it("leaves the same rows when run twice", async () => {
      const { importer, db } = await setup();
      await seedLegacyProvider(legacySeeder, { owner: "akash1a" });
      await seedLegacySnapshot(legacySeeder, {
        owner: "akash1a",
        checkDate: new Date("2026-03-01T12:00:00.000Z"),
        availableCPU: 1n,
        nodes: [{ gpuAllocatable: 1n, gpuAllocated: 1n, gpus: [{ vendor: "nvidia", name: "t4" }] }]
      });
      const args = createArgs({ from: "2026-03-01", to: "2026-03-01" });

      await importer.import(args);
      const rowsAfterFirstRun = { days: await db.select().from(providerDailyStats), gpus: await db.select().from(providerGpuDailyStats) };
      const secondReport = await importer.import(args);

      expect({ days: await db.select().from(providerDailyStats), gpus: await db.select().from(providerGpuDailyStats) }).toEqual(rowsAfterFirstRun);
      expect(rowsAfterFirstRun.gpus).toHaveLength(1);
      expect(secondReport).toMatchObject({ foundCount: 1, importedCount: 0, keptCount: 1 });
    });

    it("keeps what the daily stats recorder stored for a provider's day and imports the providers it did not record", async () => {
      const { importer, db, dailyStats } = await setup();
      const recordedAt = new Date("2026-03-01T23:50:00.000Z");
      const recorded = summarizeProviderDay({
        leaseCount: 9,
        nodes: [
          {
            name: "node",
            cpu: { allocatable: 0, allocated: 0 },
            memory: { allocatable: 0, allocated: 0 },
            ephemeralStorage: { allocatable: 0, allocated: 0 },
            gpu: { quantity: { allocatable: 1, allocated: 0 }, info: [{ vendor: "amd", name: "mi300x", modelId: "", interface: "", memorySize: "" }] },
            storageClasses: [],
            cpus: []
          }
        ]
      });
      await dailyStats.recordDay({ date: "2026-03-01", recordedAt, providers: [{ owner: "akash1recorded", hostUri: "https://recorded:8443", ...recorded }] });
      const rowsBeforeImport = { days: await db.select().from(providerDailyStats), gpus: await db.select().from(providerGpuDailyStats) };
      for (const owner of ["akash1recorded", "akash1legacyonly"]) {
        await seedLegacyProvider(legacySeeder, { owner });
        await seedLegacySnapshot(legacySeeder, {
          owner,
          checkDate: new Date("2026-03-01T12:00:00.000Z"),
          leaseCount: 1,
          nodes: [{ gpuAllocatable: 1n, gpuAllocated: 1n, gpus: [{ vendor: "nvidia", name: "t4" }] }]
        });
      }

      const report = await importer.import(createArgs({ from: "2026-03-01", to: "2026-03-01" }));

      expect(await db.select().from(providerDailyStats).where(eq(providerDailyStats.owner, "akash1recorded"))).toEqual(rowsBeforeImport.days);
      expect(await db.select().from(providerGpuDailyStats).where(eq(providerGpuDailyStats.owner, "akash1recorded"))).toEqual(rowsBeforeImport.gpus);
      expect(
        await db
          .select({ owner: providerGpuDailyStats.owner, model: providerGpuDailyStats.model })
          .from(providerGpuDailyStats)
          .where(eq(providerGpuDailyStats.owner, "akash1legacyonly"))
      ).toEqual([{ owner: "akash1legacyonly", model: "t4" }]);
      expect(report).toMatchObject({ foundCount: 2, importedCount: 1, keptCount: 1 });
    });

    it("skips a provider day whose legacy values its columns cannot hold", async () => {
      const { importer, db } = await setup();
      await seedLegacyProvider(legacySeeder, { owner: "akash1negative" });
      await seedLegacyProvider(legacySeeder, { owner: "akash1normal" });
      await seedLegacySnapshot(legacySeeder, { owner: "akash1negative", checkDate: new Date("2026-03-01T12:00:00.000Z"), availableCPU: -1n });
      await seedLegacySnapshot(legacySeeder, { owner: "akash1normal", checkDate: new Date("2026-03-01T12:00:00.000Z"), availableCPU: 1n });

      const report = await importer.import(createArgs({ from: "2026-03-01", to: "2026-03-01" }));

      expect(await selectDays(db)).toEqual([{ date: "2026-03-01", owner: "akash1normal", availableCpu: 1n }]);
      expect(report).toMatchObject({ foundCount: 2, importedCount: 1, outOfRangeCount: 1 });
    });

    describe("when it is a dry run", () => {
      it("counts what it would import without writing anything", async () => {
        const { importer, db, dailyStats } = await setup();
        await dailyStats.recordDay({
          date: "2026-03-01",
          recordedAt: new Date("2026-03-01T23:50:00.000Z"),
          providers: [{ owner: "akash1recorded", hostUri: "https://recorded:8443", ...summarizeProviderDay({}) }]
        });
        const rowsBeforeImport = await db.select().from(providerDailyStats);
        for (const owner of ["akash1recorded", "akash1a", "akash1b"]) {
          await seedLegacyProvider(legacySeeder, { owner });
          await seedLegacySnapshot(legacySeeder, {
            owner,
            checkDate: new Date("2026-03-01T12:00:00.000Z"),
            nodes: [{ gpuAllocatable: 1n, gpuAllocated: 0n, gpus: [{ vendor: "nvidia", name: "t4" }] }]
          });
        }

        const report = await importer.import(createArgs({ from: "2026-03-01", to: "2026-03-01", dryRun: true }));

        expect(await db.select().from(providerDailyStats)).toEqual(rowsBeforeImport);
        expect(await db.select().from(providerGpuDailyStats)).toEqual([]);
        expect(report).toMatchObject({ dryRun: true, foundCount: 3, importedCount: 2, keptCount: 1 });
      });
    });
  });

  describe("legacy database connection", () => {
    it("refuses to write to the legacy database", async () => {
      await setup();

      await expect(container.resolve(LEGACY_PG_CLIENT)`INSERT INTO "provider" ("owner", "hostUri") VALUES ('akash1a', 'https://a:8443')`).rejects.toThrow(
        /read-only transaction/
      );
    });
  });

  async function setup() {
    await createLegacyProviderSnapshotTables(legacySeeder);
    return {
      importer: container.resolve(LegacyHistoryImporterService),
      dailyStats: container.resolve(ProviderDailyStatsRepository),
      db: container.resolve<PostgresJsDatabase>(DRIZZLE_DB)
    };
  }
});

function createArgs(overrides: Partial<LegacyHistoryImportArgs>): LegacyHistoryImportArgs {
  return { to: "2026-03-01", dryRun: false, batchSize: 500, ...overrides };
}

async function selectDays(db: PostgresJsDatabase) {
  return await db
    .select({ date: providerDailyStats.date, owner: providerDailyStats.owner, availableCpu: providerDailyStats.availableCpu })
    .from(providerDailyStats)
    .orderBy(asc(providerDailyStats.date), asc(providerDailyStats.owner));
}
