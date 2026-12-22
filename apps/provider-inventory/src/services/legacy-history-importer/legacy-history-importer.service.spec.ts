import type { LoggerService } from "@akashnetwork/logging";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { LegacyProviderSnapshot, LegacyResources } from "@src/domain/legacy-provider-day/legacy-provider-day";
import { toLegacyProviderDayRecord } from "@src/domain/legacy-provider-day/legacy-provider-day";
import { MAX_INT64 } from "@src/domain/resource-pair/resource-pair";
import type { LegacyHistoryImportArgs } from "@src/lib/legacy-history-import-args/legacy-history-import-args";
import type { LoggerFactory } from "@src/providers/logger-factory.provider";
import type { LegacyProviderSnapshotRepository } from "@src/repositories/legacy-provider-snapshot/legacy-provider-snapshot.repository";
import type { ProviderDailyStatsRepository } from "@src/repositories/provider-daily-stats/provider-daily-stats.repository";
import { LegacyHistoryImporterService } from "./legacy-history-importer.service";

const NO_RESOURCES: LegacyResources = { cpu: null, gpu: null, memory: null, ephemeralStorage: null, persistentStorage: null };

describe(LegacyHistoryImporterService.name, () => {
  it("logs under its own context", () => {
    const { loggerFactory } = setup();

    expect(loggerFactory).toHaveBeenCalledWith({ context: "LegacyHistoryImporter" });
  });

  describe("import", () => {
    it("adds each day's legacy provider days in order, from the first to the last day", async () => {
      const { importer, legacySnapshots, dailyStats } = setup({
        snapshotsByDay: { "2024-02-28": [createSnapshot("akash1a")], "2024-03-01": [createSnapshot("akash1b")] }
      });

      await importer.import(createArgs({ from: "2024-02-28", to: "2024-03-01" }));

      expect(legacySnapshots.findLastSuccessfulSnapshots.mock.calls.map(([input]) => input.date)).toEqual(["2024-02-28", "2024-02-29", "2024-03-01"]);
      expect(dailyStats.insertMissingDays.mock.calls).toEqual([
        [{ date: "2024-02-28", providers: [toLegacyProviderDayRecord(createSnapshot("akash1a"))] }],
        [{ date: "2024-03-01", providers: [toLegacyProviderDayRecord(createSnapshot("akash1b"))] }]
      ]);
    });

    it("starts from the legacy history's first day when given no first day", async () => {
      const { importer, legacySnapshots } = setup({ firstDay: "2024-02-29" });

      const report = await importer.import(createArgs({ to: "2024-03-01" }));

      expect(legacySnapshots.findLastSuccessfulSnapshots.mock.calls.map(([input]) => input.date)).toEqual(["2024-02-29", "2024-03-01"]);
      expect(report).toMatchObject({ from: "2024-02-29", to: "2024-03-01", dayCount: 2 });
    });

    it("does not look up the legacy history's first day when given one", async () => {
      const { importer, legacySnapshots } = setup({ firstDay: "2020-01-01" });

      await importer.import(createArgs({ from: "2024-03-01", to: "2024-03-01" }));

      expect(legacySnapshots.findFirstDay).not.toHaveBeenCalled();
    });

    it("imports nothing when the legacy history is empty", async () => {
      const { importer, legacySnapshots, dailyStats } = setup({ firstDay: null });

      const report = await importer.import(createArgs({ to: "2024-03-01" }));

      expect(legacySnapshots.findLastSuccessfulSnapshots).not.toHaveBeenCalled();
      expect(dailyStats.insertMissingDays).not.toHaveBeenCalled();
      expect(report).toEqual({ from: null, to: "2024-03-01", dayCount: 0, dryRun: false, foundCount: 0, importedCount: 0, keptCount: 0, outOfRangeCount: 0 });
    });

    it("imports nothing when the legacy history starts after the last day", async () => {
      const { importer, legacySnapshots } = setup({ firstDay: "2024-03-02" });

      const report = await importer.import(createArgs({ to: "2024-03-01" }));

      expect(legacySnapshots.findLastSuccessfulSnapshots).not.toHaveBeenCalled();
      expect(report.dayCount).toBe(0);
    });

    it("pages through a day's providers by owner until a page comes back short", async () => {
      const { importer, legacySnapshots, dailyStats } = setup({
        snapshotsByDay: { "2024-03-01": ["akash1a", "akash1b", "akash1c", "akash1d", "akash1e"].map(owner => createSnapshot(owner)) }
      });

      await importer.import(createArgs({ from: "2024-03-01", to: "2024-03-01", batchSize: 2 }));

      expect(legacySnapshots.findLastSuccessfulSnapshots.mock.calls).toEqual([
        [{ date: "2024-03-01", afterOwner: undefined, limit: 2 }],
        [{ date: "2024-03-01", afterOwner: "akash1b", limit: 2 }],
        [{ date: "2024-03-01", afterOwner: "akash1d", limit: 2 }]
      ]);
      expect(dailyStats.insertMissingDays.mock.calls.map(([input]) => input.providers.map(provider => provider.owner))).toEqual([
        ["akash1a", "akash1b"],
        ["akash1c", "akash1d"],
        ["akash1e"]
      ]);
    });

    it("asks for one more page after a full one", async () => {
      const { importer, legacySnapshots } = setup({ snapshotsByDay: { "2024-03-01": [createSnapshot("akash1a"), createSnapshot("akash1b")] } });

      await importer.import(createArgs({ from: "2024-03-01", to: "2024-03-01", batchSize: 2 }));

      expect(legacySnapshots.findLastSuccessfulSnapshots).toHaveBeenCalledTimes(2);
      expect(legacySnapshots.findLastSuccessfulSnapshots).toHaveBeenLastCalledWith({ date: "2024-03-01", afterOwner: "akash1b", limit: 2 });
    });

    it("counts the provider days it added and the ones already stored", async () => {
      const { importer, dailyStats } = setup({
        snapshotsByDay: {
          "2024-03-01": [createSnapshot("akash1a"), createSnapshot("akash1b"), createSnapshot("akash1c")],
          "2024-03-02": [createSnapshot("akash1a")]
        }
      });
      dailyStats.insertMissingDays.mockImplementation(async input => (input.date === "2024-03-01" ? 1 : 0));

      const report = await importer.import(createArgs({ from: "2024-03-01", to: "2024-03-02" }));

      expect(report).toEqual({
        from: "2024-03-01",
        to: "2024-03-02",
        dayCount: 2,
        dryRun: false,
        foundCount: 4,
        importedCount: 1,
        keptCount: 3,
        outOfRangeCount: 0
      });
    });

    it("skips a provider day whose values its columns cannot hold and imports the rest", async () => {
      const outOfRange = createSnapshot("akash1huge", { available: { ...NO_RESOURCES, memory: MAX_INT64 + 1n } });
      const negative = createSnapshot("akash1negative", { active: { ...NO_RESOURCES, cpu: -1n } });
      const largest = createSnapshot("akash1largest", { available: { ...NO_RESOURCES, memory: MAX_INT64 } });
      const { importer, dailyStats, logger } = setup({ snapshotsByDay: { "2024-03-01": [outOfRange, largest, negative] } });

      const report = await importer.import(createArgs({ from: "2024-03-01", to: "2024-03-01" }));

      expect(dailyStats.insertMissingDays).toHaveBeenCalledWith({ date: "2024-03-01", providers: [toLegacyProviderDayRecord(largest)] });
      expect(logger.warn).toHaveBeenCalledWith({
        event: "LEGACY_HISTORY_OUT_OF_RANGE",
        date: "2024-03-01",
        owner: "akash1huge",
        hostUri: "https://akash1huge:8443"
      });
      expect(logger.warn).toHaveBeenCalledWith({
        event: "LEGACY_HISTORY_OUT_OF_RANGE",
        date: "2024-03-01",
        owner: "akash1negative",
        hostUri: "https://akash1negative:8443"
      });
      expect(report).toMatchObject({ foundCount: 3, importedCount: 1, keptCount: 0, outOfRangeCount: 2 });
    });

    it("adds up the skipped provider days of every page and day", async () => {
      const outOfRange = (owner: string) => createSnapshot(owner, { active: { ...NO_RESOURCES, cpu: -1n } });
      const { importer, logger } = setup({
        snapshotsByDay: { "2024-03-01": [outOfRange("akash1a"), outOfRange("akash1b"), outOfRange("akash1c")], "2024-03-02": [outOfRange("akash1a")] }
      });

      const report = await importer.import(createArgs({ from: "2024-03-01", to: "2024-03-02", batchSize: 2 }));

      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "LEGACY_HISTORY_DAY_IMPORTED", date: "2024-03-01", outOfRangeCount: 3 }));
      expect(report.outOfRangeCount).toBe(4);
    });

    it("logs the counts of each day and of the whole import", async () => {
      const { importer, logger } = setup({
        snapshotsByDay: { "2024-03-01": [createSnapshot("akash1a"), createSnapshot("akash1b")] },
        insertedPerBatch: 1
      });

      await importer.import(createArgs({ from: "2024-03-01", to: "2024-03-02" }));

      expect(logger.info.mock.calls).toEqual([
        [{ event: "LEGACY_HISTORY_IMPORT_STARTED", from: "2024-03-01", to: "2024-03-02", dayCount: 2, dryRun: false }],
        [{ event: "LEGACY_HISTORY_DAY_IMPORTED", date: "2024-03-01", dryRun: false, foundCount: 2, importedCount: 1, keptCount: 1, outOfRangeCount: 0 }],
        [{ event: "LEGACY_HISTORY_DAY_IMPORTED", date: "2024-03-02", dryRun: false, foundCount: 0, importedCount: 0, keptCount: 0, outOfRangeCount: 0 }],
        [
          {
            event: "LEGACY_HISTORY_IMPORT_COMPLETED",
            from: "2024-03-01",
            to: "2024-03-02",
            dayCount: 2,
            dryRun: false,
            foundCount: 2,
            importedCount: 1,
            keptCount: 1,
            outOfRangeCount: 0
          }
        ]
      ]);
    });

    it("lets a failing day stop the import", async () => {
      const { importer, dailyStats } = setup({ snapshotsByDay: { "2024-03-01": [createSnapshot("akash1a")], "2024-03-02": [createSnapshot("akash1a")] } });
      const error = new Error("connection lost");
      dailyStats.insertMissingDays.mockRejectedValueOnce(error);

      await expect(importer.import(createArgs({ from: "2024-03-01", to: "2024-03-02" }))).rejects.toBe(error);
      expect(dailyStats.insertMissingDays).toHaveBeenCalledTimes(1);
    });

    describe("when it is a dry run", () => {
      it("counts the provider days it would add without writing any", async () => {
        const { importer, dailyStats } = setup({
          snapshotsByDay: { "2024-03-01": [createSnapshot("akash1a"), createSnapshot("akash1b"), createSnapshot("akash1c")] }
        });
        dailyStats.countRecordedProviders.mockResolvedValue(1);

        const report = await importer.import(createArgs({ from: "2024-03-01", to: "2024-03-01", dryRun: true }));

        expect(dailyStats.insertMissingDays).not.toHaveBeenCalled();
        expect(dailyStats.countRecordedProviders).toHaveBeenCalledWith({ date: "2024-03-01", owners: ["akash1a", "akash1b", "akash1c"] });
        expect(report).toMatchObject({ dryRun: true, foundCount: 3, importedCount: 2, keptCount: 1 });
      });
    });
  });

  function setup(input?: { firstDay?: string | null; snapshotsByDay?: Record<string, LegacyProviderSnapshot[]>; insertedPerBatch?: number }) {
    const legacySnapshots = mock<LegacyProviderSnapshotRepository>();
    const dailyStats = mock<ProviderDailyStatsRepository>();
    const logger = mock<LoggerService>();
    const loggerFactory = vi.fn<LoggerFactory>().mockReturnValue(logger);

    legacySnapshots.findFirstDay.mockResolvedValue(input?.firstDay === undefined ? "2024-03-01" : input.firstDay);
    legacySnapshots.findLastSuccessfulSnapshots.mockImplementation(async ({ date, afterOwner, limit }) => {
      const snapshots = input?.snapshotsByDay?.[date] ?? [];
      return snapshots.filter(snapshot => afterOwner === undefined || snapshot.owner > afterOwner).slice(0, limit);
    });
    dailyStats.insertMissingDays.mockImplementation(async ({ providers }) => input?.insertedPerBatch ?? providers.length);

    const importer = new LegacyHistoryImporterService(legacySnapshots, dailyStats, loggerFactory);

    return { importer, legacySnapshots, dailyStats, logger, loggerFactory };
  }
});

function createArgs(overrides: Partial<LegacyHistoryImportArgs>): LegacyHistoryImportArgs {
  return { to: "2024-03-01", dryRun: false, batchSize: 500, ...overrides };
}

function createSnapshot(owner: string, overrides?: Partial<LegacyProviderSnapshot>): LegacyProviderSnapshot {
  return {
    owner,
    hostUri: `https://${owner}:8443`,
    checkDate: new Date("2024-03-01T23:45:00.000Z"),
    leaseCount: 1,
    deploymentCount: 1,
    active: NO_RESOURCES,
    pending: NO_RESOURCES,
    available: { ...NO_RESOURCES, cpu: 1000n },
    nodes: [],
    ...overrides
  };
}
