import type { LoggerService } from "@akashnetwork/logging";
import partition from "lodash/partition";
import { inject, singleton } from "tsyringe";

import { toLegacyProviderDayRecord } from "@src/domain/legacy-provider-day/legacy-provider-day";
import { fitsDailyStatsColumns } from "@src/domain/provider-day-summary/provider-day-summary";
import { type LegacyHistoryImportArgs, toDay } from "@src/lib/legacy-history-import-args/legacy-history-import-args";
import type { LoggerFactory } from "@src/providers/logger-factory.provider";
import { LOGGER_FACTORY } from "@src/providers/logger-factory.provider";
import { LegacyProviderSnapshotRepository } from "@src/repositories/legacy-provider-snapshot/legacy-provider-snapshot.repository";
import type { SeenProviderDayRecord } from "@src/repositories/provider-daily-stats/provider-daily-stats.repository";
import { ProviderDailyStatsRepository } from "@src/repositories/provider-daily-stats/provider-daily-stats.repository";

export interface LegacyHistoryImportCounts {
  /** Providers with a last successful legacy snapshot on the day. */
  foundCount: number;
  /** Provider days added, or that a dry run would add. */
  importedCount: number;
  /** Provider days already stored, by the daily stats recorder or an earlier import, and left as they are. */
  keptCount: number;
  /** Provider days whose legacy values the daily stats columns cannot hold. */
  outOfRangeCount: number;
}

export interface LegacyHistoryImportReport extends LegacyHistoryImportCounts {
  from: string | null;
  to: string;
  dayCount: number;
  dryRun: boolean;
}

const DAY_IN_MS = 24 * 60 * 60 * 1000;
const NO_COUNTS: LegacyHistoryImportCounts = { foundCount: 0, importedCount: 0, keptCount: 0, outOfRangeCount: 0 };

@singleton()
export class LegacyHistoryImporterService {
  readonly #legacySnapshots: LegacyProviderSnapshotRepository;
  readonly #dailyStats: ProviderDailyStatsRepository;
  readonly #logger: LoggerService;

  constructor(
    legacySnapshots: LegacyProviderSnapshotRepository,
    dailyStats: ProviderDailyStatsRepository,
    @inject(LOGGER_FACTORY) loggerFactory: LoggerFactory
  ) {
    this.#legacySnapshots = legacySnapshots;
    this.#dailyStats = dailyStats;
    this.#logger = loggerFactory({ context: "LegacyHistoryImporter" });
  }

  async import(args: LegacyHistoryImportArgs): Promise<LegacyHistoryImportReport> {
    const from = args.from ?? (await this.#legacySnapshots.findFirstDay());
    const days = from === null ? [] : listDays(from, args.to);
    this.#logger.info({ event: "LEGACY_HISTORY_IMPORT_STARTED", from, to: args.to, dayCount: days.length, dryRun: args.dryRun });

    let totals = NO_COUNTS;
    for (const date of days) {
      const counts = await this.#importDay(date, args);
      totals = addCounts(totals, counts);
      this.#logger.info({ event: "LEGACY_HISTORY_DAY_IMPORTED", date, dryRun: args.dryRun, ...counts });
    }

    const report = { from, to: args.to, dayCount: days.length, dryRun: args.dryRun, ...totals };
    this.#logger.info({ event: "LEGACY_HISTORY_IMPORT_COMPLETED", ...report });

    return report;
  }

  async #importDay(date: string, args: LegacyHistoryImportArgs): Promise<LegacyHistoryImportCounts> {
    let counts = NO_COUNTS;
    let afterOwner: string | undefined;

    while (true) {
      const snapshots = await this.#legacySnapshots.findLastSuccessfulSnapshots({ date, afterOwner, limit: args.batchSize });
      if (snapshots.length === 0) return counts;

      const [storable, outOfRange] = partition(snapshots.map(toLegacyProviderDayRecord), fitsDailyStatsColumns);
      outOfRange.forEach(record => this.#reportOutOfRange(date, record));

      const importedCount = await this.#importBatch(date, storable, args.dryRun);
      counts = addCounts(counts, {
        foundCount: snapshots.length,
        importedCount,
        keptCount: storable.length - importedCount,
        outOfRangeCount: outOfRange.length
      });

      if (snapshots.length < args.batchSize) return counts;
      afterOwner = snapshots[snapshots.length - 1].owner;
    }
  }

  async #importBatch(date: string, providers: SeenProviderDayRecord[], dryRun: boolean): Promise<number> {
    if (!dryRun) return await this.#dailyStats.insertMissingDays({ date, providers });

    const recordedCount = await this.#dailyStats.countRecordedProviders({ date, owners: providers.map(provider => provider.owner) });
    return providers.length - recordedCount;
  }

  #reportOutOfRange(date: string, record: SeenProviderDayRecord): void {
    this.#logger.warn({ event: "LEGACY_HISTORY_OUT_OF_RANGE", date, owner: record.owner, hostUri: record.hostUri });
  }
}

function listDays(from: string, to: string): string[] {
  const days: string[] = [];
  for (let time = Date.parse(`${from}T00:00:00.000Z`); time <= Date.parse(`${to}T00:00:00.000Z`); time += DAY_IN_MS) {
    days.push(toDay(new Date(time)));
  }

  return days;
}

function addCounts(a: LegacyHistoryImportCounts, b: LegacyHistoryImportCounts): LegacyHistoryImportCounts {
  return {
    foundCount: a.foundCount + b.foundCount,
    importedCount: a.importedCount + b.importedCount,
    keptCount: a.keptCount + b.keptCount,
    outOfRangeCount: a.outOfRangeCount + b.outOfRangeCount
  };
}
