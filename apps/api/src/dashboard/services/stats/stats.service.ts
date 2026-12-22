import { AkashBlock as Block } from "@akashnetwork/database/dbSchemas/akash";
import type { Day } from "@akashnetwork/database/dbSchemas/base";
import { CosmosHttpService } from "@akashnetwork/http-sdk";
import { createOtelLogger } from "@akashnetwork/logging/otel";
import { addHours, differenceInSeconds, max, min, minutesToSeconds, subHours } from "date-fns";
import assert from "http-assert";
import uniqBy from "lodash/uniqBy";
import { inject, singleton } from "tsyringe";

import { Memoize, memoizeAsync } from "@src/caching/helpers";
import { DenomExchangeService } from "@src/chain/services/denom-exchange/denom-exchange.service";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import type { BmeDashboardDataResponse, BmePeriodData } from "@src/dashboard/http-schemas/bme-dashboard-data/bme-dashboard-data.schema";
import { BmeStatusHistoryResponse } from "@src/dashboard/http-schemas/bme-status-history/bme-status-history.schema";
import { GraphDataResponse } from "@src/dashboard/http-schemas/graph-data/graph-data.schema";
import {
  LeasesDurationParams,
  LeasesDurationQuery,
  LeasesDurationResponse,
  MAX_LEASES_DURATION_RESULTS
} from "@src/dashboard/http-schemas/leases-duration/leases-duration.schema";
import { MarketDataParams } from "@src/dashboard/http-schemas/market-data/market-data.schema";
import type { SinkDashboardDataResponse, SinkPeriodData } from "@src/dashboard/http-schemas/sink-dashboard-data/sink-dashboard-data.schema";
import type { SinkTransfersQuery, SinkTransfersResponse, SinkTransferStatus } from "@src/dashboard/http-schemas/sink-transfers/sink-transfers.schema";
import type {
  SinkUnbondingsCohort,
  SinkUnbondingsDay,
  SinkUnbondingsMilestone,
  SinkUnbondingsResponse
} from "@src/dashboard/http-schemas/sink-unbondings/sink-unbondings.schema";
import { fromInventoryNetworkCapacity, type NetworkCapacity } from "@src/dashboard/lib/network-capacity/network-capacity";
import { DASHBOARD_CONFIG, type DashboardConfig } from "@src/dashboard/providers/config.provider";
import type { SinkMigrationMilestone } from "@src/dashboard/providers/sink-migration-milestones.provider";
import { SINK_MIGRATION_MILESTONES } from "@src/dashboard/providers/sink-migration-milestones.provider";
import { StatsRepository } from "@src/dashboard/repositories/stats";
import type {
  SinkDashboardTotalsRow,
  SinkTotalsRow,
  SinkUnbondingCohortRow,
  SinkUnbondingDailyAmountRow,
  SinkUnbondingMilestoneRow
} from "@src/dashboard/repositories/stats/stats.repository";
import {
  type TrialCreditSpendDayOutput,
  TrialCreditSpendDayRepository
} from "@src/dashboard/repositories/trial-credit-spend-day/trial-credit-spend-day.repository";
import { ConsoleTrialCreditSpendService, type SpendWindow } from "@src/dashboard/services/console-trial-credit-spend/console-trial-credit-spend.service";
import { FrozenWalletStatsService } from "@src/dashboard/services/frozen-wallet-stats/frozen-wallet-stats.service";
import { DayRepository } from "@src/gpu/repositories/day.repository";
import { ProviderInventoryCapacityHttpService } from "@src/provider/services/provider-inventory-capacity-http/provider-inventory-capacity-http.service";
import { ProviderInventoryDelegationService } from "@src/provider/services/provider-inventory-delegation/provider-inventory-delegation.service";
import { ProviderInventoryGraphDataService } from "@src/provider/services/provider-inventory-graph-data/provider-inventory-graph-data.service";
import { StatsItem } from "@src/types/provider";
import { forEachInChunks } from "@src/utils/array/array";
import { createLoggingExecutor } from "@src/utils/logging";
import type { AuthorizedGraphDataName, DashboardGraphDataName, FrozenWalletGraphDataName, SinkGraphDataName } from "./stats.types";
import { isFrozenWalletGraphDataName, isSinkGraphDataName } from "./stats.types";

const numberOrZero: (x: number | undefined | null) => number = (x: number | undefined | null) => (typeof x === "number" ? x : 0);

const combinedActSpent = (b: { totalUUsdcSpent?: number | null; totalUActSpent?: number | null }) =>
  numberOrZero(b.totalUUsdcSpent) + numberOrZero(b.totalUActSpent);

const logger = createOtelLogger({ context: "StatsService" });
const runOrLog = createLoggingExecutor(logger);

type DateValue = { date: Date; value: number };

type BlockMetricConfig = {
  attributes: (keyof Block)[];
  getter: (block: Block) => number;
  isRelative?: boolean;
  dashboardKey?: DashboardGraphDataName;
  bmeDashboardKey?: Exclude<keyof BmePeriodData, "date">;
  requireBme?: boolean;
};

export const emptyNetworkCapacity = {
  activeProviderCount: 0,
  activeCPU: 0,
  activeGPU: 0,
  activeMemory: 0,
  activeStorage: 0,
  pendingCPU: 0,
  pendingGPU: 0,
  pendingMemory: 0,
  pendingStorage: 0,
  availableCPU: 0,
  availableGPU: 0,
  availableMemory: 0,
  availableStorage: 0,
  totalCPU: 0,
  totalGPU: 0,
  totalMemory: 0,
  totalStorage: 0,
  activeEphemeralStorage: 0,
  pendingEphemeralStorage: 0,
  availableEphemeralStorage: 0,
  activePersistentStorage: 0,
  pendingPersistentStorage: 0,
  availablePersistentStorage: 0,
  totalEphemeralStorage: 0,
  totalPersistentStorage: 0
};

const blockMetrics: Partial<Record<AuthorizedGraphDataName, BlockMetricConfig>> = {
  dailyUAktSpent: { attributes: ["totalUAktSpent"], getter: b => numberOrZero(b.totalUAktSpent), dashboardKey: "dailyUAktSpent", isRelative: true },
  dailyUActSpent: { attributes: ["totalUUsdcSpent", "totalUActSpent"], getter: combinedActSpent, dashboardKey: "dailyUActSpent", isRelative: true },
  dailyUUsdcSpent: { attributes: ["totalUUsdcSpent", "totalUActSpent"], getter: combinedActSpent, dashboardKey: "dailyUUsdcSpent", isRelative: true },
  dailyUUsdSpent: { attributes: ["totalUUsdSpent"], getter: b => numberOrZero(b.totalUUsdSpent), dashboardKey: "dailyUUsdSpent", isRelative: true },
  dailyLeaseCount: { attributes: ["totalLeaseCount"], getter: b => numberOrZero(b.totalLeaseCount), dashboardKey: "dailyLeaseCount", isRelative: true },
  activeStorage: {
    attributes: ["activeEphemeralStorage", "activePersistentStorage"],
    getter: b => numberOrZero(b.activeEphemeralStorage) + numberOrZero(b.activePersistentStorage),
    dashboardKey: "activeStorage"
  },
  totalUAktSpent: { attributes: ["totalUAktSpent"], getter: b => numberOrZero(b.totalUAktSpent), dashboardKey: "totalUAktSpent" },
  totalUActSpent: { attributes: ["totalUUsdcSpent", "totalUActSpent"], getter: combinedActSpent, dashboardKey: "totalUActSpent" },
  totalUUsdcSpent: { attributes: ["totalUUsdcSpent", "totalUActSpent"], getter: combinedActSpent, dashboardKey: "totalUUsdcSpent" },
  totalUUsdSpent: { attributes: ["totalUUsdSpent"], getter: b => numberOrZero(b.totalUUsdSpent), dashboardKey: "totalUUsdSpent" },
  activeLeaseCount: { attributes: ["activeLeaseCount"], getter: b => numberOrZero(b.activeLeaseCount), dashboardKey: "activeLeaseCount" },
  totalLeaseCount: { attributes: ["totalLeaseCount"], getter: b => numberOrZero(b.totalLeaseCount), dashboardKey: "totalLeaseCount" },
  activeCPU: { attributes: ["activeCPU"], getter: b => numberOrZero(b.activeCPU), dashboardKey: "activeCPU" },
  activeGPU: { attributes: ["activeGPU"], getter: b => numberOrZero(b.activeGPU), dashboardKey: "activeGPU" },
  activeMemory: { attributes: ["activeMemory"], getter: b => numberOrZero(b.activeMemory), dashboardKey: "activeMemory" },
  totalAktBurnedForAct: {
    attributes: ["totalUaktBurnedForUact"],
    getter: b => numberOrZero(b.totalUaktBurnedForUact),
    requireBme: true,
    bmeDashboardKey: "totalAktBurnedForAct"
  },
  dailyAktBurnedForAct: {
    attributes: ["totalUaktBurnedForUact"],
    getter: b => numberOrZero(b.totalUaktBurnedForUact),
    isRelative: true,
    requireBme: true,
    bmeDashboardKey: "dailyAktBurnedForAct"
  },
  totalActMinted: { attributes: ["totalUactMinted"], getter: b => numberOrZero(b.totalUactMinted), requireBme: true, bmeDashboardKey: "totalActMinted" },
  dailyActMinted: {
    attributes: ["totalUactMinted"],
    getter: b => numberOrZero(b.totalUactMinted),
    isRelative: true,
    requireBme: true,
    bmeDashboardKey: "dailyActMinted"
  },
  totalActBurnedForAkt: {
    attributes: ["totalUactBurnedForUakt"],
    getter: b => numberOrZero(b.totalUactBurnedForUakt),
    requireBme: true,
    bmeDashboardKey: "totalActBurnedForAkt"
  },
  dailyActBurnedForAkt: {
    attributes: ["totalUactBurnedForUakt"],
    getter: b => numberOrZero(b.totalUactBurnedForUakt),
    isRelative: true,
    requireBme: true,
    bmeDashboardKey: "dailyActBurnedForAkt"
  },
  totalAktReminted: {
    attributes: ["totalUaktReminted"],
    getter: b => numberOrZero(b.totalUaktReminted),
    requireBme: true,
    bmeDashboardKey: "totalAktReminted"
  },
  dailyAktReminted: {
    attributes: ["totalUaktReminted"],
    getter: b => numberOrZero(b.totalUaktReminted),
    isRelative: true,
    requireBme: true,
    bmeDashboardKey: "dailyAktReminted"
  },
  netAktBurned: {
    attributes: ["totalUaktBurnedForUact", "totalUaktReminted"],
    getter: b => numberOrZero(b.totalUaktBurnedForUact) - numberOrZero(b.totalUaktReminted),
    requireBme: true,
    bmeDashboardKey: "netAktBurned"
  },
  dailyNetAktBurned: {
    attributes: ["totalUaktBurnedForUact", "totalUaktReminted"],
    getter: b => numberOrZero(b.totalUaktBurnedForUact) - numberOrZero(b.totalUaktReminted),
    isRelative: true,
    requireBme: true,
    bmeDashboardKey: "dailyNetAktBurned"
  },
  outstandingAct: { attributes: ["outstandingUact"], getter: b => numberOrZero(b.outstandingUact), requireBme: true, bmeDashboardKey: "outstandingAct" },
  vaultAkt: { attributes: ["vaultUakt"], getter: b => numberOrZero(b.vaultUakt), requireBme: true, bmeDashboardKey: "vaultAkt" }
};

type SinkMetricConfig = {
  getter: (totals: SinkTotalsRow) => number;
  isRelative?: boolean;
  dashboardKey: Exclude<keyof SinkPeriodData, "date" | "medianSecondsToMint">;
};

const sinkMetrics: Record<SinkGraphDataName, SinkMetricConfig> = {
  sinkMintedUakt: { getter: totals => totals.mintedUakt, dashboardKey: "mintedUakt" },
  dailySinkMintedUakt: { getter: totals => totals.mintedUakt, isRelative: true, dashboardKey: "dailyMintedUakt" },
  sinkMintedTransfers: { getter: totals => totals.mintedTransfers, dashboardKey: "mintedTransfers" },
  dailySinkMintedTransfers: { getter: totals => totals.mintedTransfers, isRelative: true, dashboardKey: "dailyMintedTransfers" },
  sinkPendingUakt: { getter: totals => totals.pendingUakt, dashboardKey: "pendingUakt" },
  sinkVoidedUakt: { getter: totals => totals.voidedUakt, dashboardKey: "voidedUakt" },
  sinkRefundPendingUakt: { getter: totals => totals.refundPendingUakt, dashboardKey: "refundPendingUakt" },
  sinkRefundedUakt: { getter: totals => totals.refundedUakt, dashboardKey: "refundedUakt" },
  sinkUniqueSenders: { getter: totals => totals.uniqueSenders, dashboardKey: "uniqueSenders" }
};

@singleton()
export class StatsService {
  constructor(
    private readonly statsRepository: StatsRepository,
    private readonly cosmosHttpService: CosmosHttpService,
    private readonly denomExchangeService: DenomExchangeService,
    @inject(SINK_MIGRATION_MILESTONES) private readonly sinkMigrationMilestones: readonly SinkMigrationMilestone[],
    private readonly trialCreditSpendDayRepository: TrialCreditSpendDayRepository,
    private readonly coreConfig: CoreConfigService,
    private readonly consoleTrialCreditSpendService: ConsoleTrialCreditSpendService,
    private readonly dayRepository: DayRepository,
    private readonly frozenWalletStatsService: FrozenWalletStatsService,
    private readonly providerInventoryGraphDataService: ProviderInventoryGraphDataService,
    private readonly providerInventoryDelegationService: ProviderInventoryDelegationService,
    private readonly providerInventoryCapacityHttpService: ProviderInventoryCapacityHttpService,
    @inject(DASHBOARD_CONFIG) private readonly dashboardConfig: DashboardConfig
  ) {}

  async getDashboardData() {
    const { latestBlockStats, compareBlockStats, secondCompareBlockStats } = await this.findLast48HoursBlocks();

    return {
      now: {
        date: latestBlockStats.datetime.toISOString(),
        height: latestBlockStats.height,
        activeLeaseCount: latestBlockStats.activeLeaseCount ?? 0,
        totalLeaseCount: latestBlockStats.totalLeaseCount ?? 0,
        dailyLeaseCount: numberOrZero(latestBlockStats.totalLeaseCount) - numberOrZero(compareBlockStats?.totalLeaseCount),
        totalUAktSpent: latestBlockStats.totalUAktSpent ?? 0,
        dailyUAktSpent: numberOrZero(latestBlockStats.totalUAktSpent) - numberOrZero(compareBlockStats?.totalUAktSpent),
        totalUActSpent: combinedActSpent(latestBlockStats),
        dailyUActSpent: combinedActSpent(latestBlockStats) - combinedActSpent(compareBlockStats ?? {}),
        totalUUsdcSpent: combinedActSpent(latestBlockStats),
        dailyUUsdcSpent: combinedActSpent(latestBlockStats) - combinedActSpent(compareBlockStats ?? {}),
        totalUUsdSpent: latestBlockStats.totalUUsdSpent ?? 0,
        dailyUUsdSpent: numberOrZero(latestBlockStats.totalUUsdSpent) - numberOrZero(compareBlockStats?.totalUUsdSpent),
        activeCPU: latestBlockStats.activeCPU ?? 0,
        activeGPU: latestBlockStats.activeGPU ?? 0,
        activeMemory: latestBlockStats.activeMemory ?? 0,
        activeStorage: numberOrZero(latestBlockStats.activeEphemeralStorage) + numberOrZero(latestBlockStats.activePersistentStorage)
      },
      compare: {
        date: compareBlockStats.datetime.toISOString(),
        height: compareBlockStats.height,
        activeLeaseCount: compareBlockStats.activeLeaseCount ?? 0,
        totalLeaseCount: compareBlockStats.totalLeaseCount ?? 0,
        dailyLeaseCount: numberOrZero(compareBlockStats.totalLeaseCount) - numberOrZero(secondCompareBlockStats.totalLeaseCount),
        totalUAktSpent: compareBlockStats.totalUAktSpent ?? 0,
        dailyUAktSpent: numberOrZero(compareBlockStats.totalUAktSpent) - numberOrZero(secondCompareBlockStats.totalUAktSpent),
        totalUActSpent: combinedActSpent(compareBlockStats),
        dailyUActSpent: combinedActSpent(compareBlockStats) - combinedActSpent(secondCompareBlockStats),
        totalUUsdcSpent: combinedActSpent(compareBlockStats),
        dailyUUsdcSpent: combinedActSpent(compareBlockStats) - combinedActSpent(secondCompareBlockStats),
        totalUUsdSpent: compareBlockStats.totalUUsdSpent ?? 0,
        dailyUUsdSpent: numberOrZero(compareBlockStats.totalUUsdSpent) - numberOrZero(secondCompareBlockStats.totalUUsdSpent),
        activeCPU: compareBlockStats.activeCPU ?? 0,
        activeGPU: compareBlockStats.activeGPU ?? 0,
        activeMemory: compareBlockStats.activeMemory ?? 0,
        activeStorage: numberOrZero(compareBlockStats.activeEphemeralStorage) + numberOrZero(compareBlockStats.activePersistentStorage)
      }
    };
  }

  private async findLast48HoursBlocks() {
    const latestBlockStats = await this.statsRepository.findLatestProcessedBlock();
    if (!latestBlockStats) {
      throw new Error("No blocks stats found");
    }

    const compareDate = subHours(latestBlockStats.datetime, 24);
    const compareBlockStats = await this.statsRepository.findFirstBlockSince(compareDate);
    if (!compareBlockStats) {
      throw new Error(`No block found since ${compareDate.toISOString()}`);
    }

    const secondCompareDate = subHours(latestBlockStats.datetime, 48);
    const secondCompareBlockStats = await this.statsRepository.findFirstBlockSince(secondCompareDate);
    if (!secondCompareBlockStats) {
      throw new Error(`No block found since ${secondCompareDate.toISOString()}`);
    }

    return { latestBlockStats, compareBlockStats, secondCompareBlockStats };
  }

  async getGraphData(dataName: AuthorizedGraphDataName): Promise<GraphDataResponse> {
    if (isSinkGraphDataName(dataName)) {
      return this.getSinkGraphData(dataName);
    }

    if (isFrozenWalletGraphDataName(dataName)) {
      return this.frozenWalletStatsService.getGraphData(dataName);
    }

    switch (dataName) {
      case "gpuUtilization":
        return this.getGpuUtilization();
      case "collateralRatio":
        return this.getCollateralRatio();
      case "dailyUUsdSpentNetOfTrialCredits":
        return this.getDailyUsdSpentNetOfTrialCredits();
      default:
        return this.getBlockGraphData(dataName);
    }
  }

  /** A day with no stored trial-credit figure is left out, so the series never shows a day's spend undeducted. */
  private async getDailyUsdSpentNetOfTrialCredits(): Promise<GraphDataResponse> {
    const [totalSpend, trialCreditSpendDays, last24Hours] = await Promise.all([
      this.fetchDailyBlockSnapshots(["totalUUsdSpent"], block => numberOrZero(block.totalUUsdSpent)),
      this.findTrialCreditSpendDays(),
      this.findNetUsdSpentOfLast24Hours()
    ]);
    const trialCreditSpendByDate = new Map(trialCreditSpendDays.map(day => [day.date, day.uusdSpent]));
    const netSpend = toRelativeValues(totalSpend).flatMap(({ date, value }) => {
      const trialCreditSpend = trialCreditSpendByDate.get(date.toISOString().slice(0, 10));
      return trialCreditSpend === undefined ? [] : [{ date, value: Math.max(0, value - trialCreditSpend) }];
    });

    return { currentValue: last24Hours.now, compareValue: last24Hours.compare, snapshots: netSpend };
  }

  /** Spans the same blocks as the dashboard's daily spend, so gross and net cover one window. */
  @Memoize({ ttlInSeconds: minutesToSeconds(5) })
  private async findNetUsdSpentOfLast24Hours(): Promise<{ now: number; compare: number }> {
    const { latestBlockStats, compareBlockStats, secondCompareBlockStats } = await this.findLast48HoursBlocks();
    const days = await this.dayRepository.getDaysAfter(startOfUtcDay(secondCompareBlockStats.datetime));
    const [now, compare] = await Promise.all([
      this.sumNetUsdSpentBetween(compareBlockStats, latestBlockStats, days),
      this.sumNetUsdSpentBetween(secondCompareBlockStats, compareBlockStats, days)
    ]);

    return { now, compare };
  }

  /** Trial credit spend is priced per day, at the AKT price the indexer used for that day's gross spend. */
  private async sumNetUsdSpentBetween(from: Block, to: Block, days: Day[]): Promise<number> {
    const trialCreditSpends = await Promise.all(splitIntoDays(from, to, days).map(window => this.consoleTrialCreditSpendService.sum(window)));
    const trialCreditSpend = trialCreditSpends.reduce((total, spend) => total + spend, 0);

    return Math.max(0, numberOrZero(to.totalUUsdSpent) - numberOrZero(from.totalUUsdSpent) - trialCreditSpend);
  }

  @Memoize({ ttlInSeconds: minutesToSeconds(5) })
  private async findTrialCreditSpendDays(): Promise<Pick<TrialCreditSpendDayOutput, "date" | "uusdSpent">[]> {
    return this.trialCreditSpendDayRepository.findAllOf(this.coreConfig.get("NETWORK"));
  }

  private async getSinkGraphData(dataName: SinkGraphDataName): Promise<GraphDataResponse> {
    const config = sinkMetrics[dataName];
    const [dailyTotals, dashboardData] = await Promise.all([this.findSinkDailyTotals(), this.getSinkDashboardData()]);
    const stats = dailyTotals.map(totals => ({ date: totals.date, value: config.getter(totals) }));

    return {
      currentValue: dashboardData.now[config.dashboardKey],
      compareValue: dashboardData.compare[config.dashboardKey],
      snapshots: config.isRelative ? toRelativeValues(stats) : stats
    };
  }

  @Memoize({ ttlInSeconds: minutesToSeconds(1) })
  private async findSinkDailyTotals(): Promise<SinkTotalsRow[]> {
    return this.statsRepository.findSinkDailyTotals();
  }

  @Memoize({ ttlInSeconds: minutesToSeconds(1) })
  async getSinkDashboardData(): Promise<SinkDashboardDataResponse> {
    const { now, compare, secondCompare } = await this.statsRepository.findSinkDashboardData();

    return { now: toSinkPeriodData(now, compare), compare: toSinkPeriodData(compare, secondCompare) };
  }

  async getSinkTransfers(query: SinkTransfersQuery): Promise<SinkTransfersResponse> {
    const [count, transfers] = await Promise.all([this.statsRepository.countSinkTransfers(), this.statsRepository.findSinkTransfers(query)]);

    return {
      count,
      results: transfers.map(transfer => ({
        owner: transfer.owner,
        height: transfer.height,
        sequence: transfer.sequence,
        recipient: transfer.recipient,
        amountUakt: transfer.amountUakt,
        status: transfer.status as SinkTransferStatus,
        createdAt: transfer.createdAt.toISOString(),
        statusHeight: transfer.statusHeight,
        statusUpdatedAt: transfer.statusUpdatedAt.toISOString()
      }))
    };
  }

  @Memoize({ ttlInSeconds: minutesToSeconds(1) })
  async getSinkUnbondings(): Promise<SinkUnbondingsResponse> {
    const milestones = this.sinkMigrationMilestones;
    const heights = milestones.map(milestone => milestone.height);
    const [summary, dailyAmounts, milestoneRows, cohortRows] = await Promise.all([
      this.statsRepository.findSinkUnbondingSummary(),
      this.statsRepository.findSinkUnbondingDailyAmounts(),
      heights.length ? this.statsRepository.findSinkUnbondingMilestones(heights) : [],
      heights.length ? this.statsRepository.findSinkUnbondingCohorts(heights) : []
    ]);

    return {
      summary,
      daily: toSinkUnbondingDays(dailyAmounts),
      milestones: toSinkUnbondingMilestones(milestones, milestoneRows),
      cohorts: toSinkUnbondingCohorts(milestones, cohortRows)
    };
  }

  private async getBlockGraphData(
    dataName: Exclude<
      AuthorizedGraphDataName,
      "gpuUtilization" | "collateralRatio" | "dailyUUsdSpentNetOfTrialCredits" | SinkGraphDataName | FrozenWalletGraphDataName
    >
  ): Promise<GraphDataResponse> {
    const config = blockMetrics[dataName];
    if (!config) {
      throw new Error(`Unknown graph data name: ${dataName}`);
    }

    let stats = await this.fetchDailyBlockSnapshots(config.attributes, config.getter, config.requireBme);

    if (dataName === "activeGPU") {
      stats = stripLeadingZeros(stats);
    }

    if (config.isRelative) {
      stats = toRelativeValues(stats);
    }

    return this.buildGraphDataResponse(stats, { dashboardKey: config.dashboardKey, bmeDashboardKey: config.bmeDashboardKey });
  }

  private async fetchDailyBlockSnapshots(attributes: (keyof Block)[], getter: (block: Block) => number, requireBme?: boolean): Promise<DateValue[]> {
    const [result, latestBlock] = await Promise.all([
      this.statsRepository.findDailyBlockSnapshots(attributes, { requireBme }),
      this.statsRepository.findLatestBlockWithAttributes(attributes, { requireBme })
    ]);

    const stats = result.map(day => ({
      date: day.date,
      value: getter(day.lastBlock!)
    }));

    if (latestBlock) {
      const blockDateStr = latestBlock.datetime.toISOString().slice(0, 10);
      const lastSnapshotDateStr = stats.length > 0 ? new Date(stats[stats.length - 1].date).toISOString().slice(0, 10) : null;

      if (!lastSnapshotDateStr || blockDateStr > lastSnapshotDateStr) {
        stats.push({ date: latestBlock.datetime, value: getter(latestBlock) });
      }
    }

    return stats;
  }

  private async buildGraphDataResponse(
    stats: DateValue[],
    options?: { dashboardKey?: DashboardGraphDataName; bmeDashboardKey?: Exclude<keyof BmePeriodData, "date"> }
  ): Promise<GraphDataResponse> {
    if (options?.dashboardKey) {
      const dashboardData = await this.getDashboardData();

      return {
        currentValue: numberOrZero(dashboardData.now[options.dashboardKey]),
        compareValue: numberOrZero(dashboardData.compare[options.dashboardKey]),
        snapshots: stats
      };
    }

    if (options?.bmeDashboardKey) {
      const bmeDashboardData = await this.getBmeDashboardData();

      return {
        currentValue: bmeDashboardData.now[options.bmeDashboardKey],
        compareValue: bmeDashboardData.compare[options.bmeDashboardKey],
        snapshots: stats
      };
    }

    return {
      currentValue: stats[stats.length - 1]?.value ?? 0,
      compareValue: stats[stats.length - 2]?.value ?? 0,
      snapshots: stats
    };
  }

  private async getGpuUtilization(): Promise<GraphDataResponse> {
    return await this.providerInventoryDelegationService.read({
      flag: FeatureFlags.PROVIDER_INVENTORY_GRAPH_DATA,
      route: "/v1/graph-data/gpuUtilization",
      fromProviderInventory: () => this.providerInventoryGraphDataService.getGpuUtilization(),
      fromLegacy: () => this.getLegacyGpuUtilization()
    });
  }

  @Memoize({ ttlInSeconds: minutesToSeconds(5) })
  private async getLegacyGpuUtilization() {
    const result = await this.statsRepository.findGpuUtilization();

    const stats = result.map(day => ({
      date: day.date,
      value: day.gpuUtilization
    }));

    return {
      currentValue: stats[stats.length - 1]?.value ?? 0,
      compareValue: stats[stats.length - 2]?.value ?? 0,
      snapshots: stats
    };
  }

  @Memoize({ ttlInSeconds: minutesToSeconds(5) })
  private async getCollateralRatio() {
    const result = await this.statsRepository.findCollateralRatio();

    const stats = result.map(day => ({
      date: day.date,
      value: day.collateralRatio
    }));

    const bmeDashboardData = await this.getBmeDashboardData();

    return {
      currentValue: bmeDashboardData.now.collateralRatio,
      compareValue: stats[stats.length - 2]?.value ?? 0,
      snapshots: stats
    };
  }

  @Memoize({ ttlInSeconds: minutesToSeconds(5) })
  async getBmeDashboardData(): Promise<BmeDashboardDataResponse> {
    const { now, compare, secondCompare } = await this.statsRepository.findBmeDashboardData();

    let collateralRatio = now.collateralRatio;

    if (collateralRatio === 0 && now.outstandingUact > 0 && now.vaultUakt > 0) {
      const aktPrice = await this.getAktPrice();

      if (aktPrice > 0) {
        collateralRatio = parseFloat(((now.vaultUakt * aktPrice) / now.outstandingUact).toFixed(6));
      }
    }

    const daily = (total: number, prevTotal: number) => total - prevTotal;

    return {
      now: {
        date: now.datetime.toISOString(),
        outstandingAct: now.outstandingUact,
        vaultAkt: now.vaultUakt,
        collateralRatio,
        totalAktBurnedForAct: now.totalUaktBurnedForUact,
        dailyAktBurnedForAct: daily(now.totalUaktBurnedForUact, compare.totalUaktBurnedForUact),
        totalActMinted: now.totalUactMinted,
        dailyActMinted: daily(now.totalUactMinted, compare.totalUactMinted),
        totalActBurnedForAkt: now.totalUactBurnedForUakt,
        dailyActBurnedForAkt: daily(now.totalUactBurnedForUakt, compare.totalUactBurnedForUakt),
        totalAktReminted: now.totalUaktReminted,
        dailyAktReminted: daily(now.totalUaktReminted, compare.totalUaktReminted),
        netAktBurned: now.totalUaktBurnedForUact - now.totalUaktReminted,
        dailyNetAktBurned: daily(now.totalUaktBurnedForUact - now.totalUaktReminted, compare.totalUaktBurnedForUact - compare.totalUaktReminted)
      },
      compare: {
        date: compare.datetime.toISOString(),
        outstandingAct: compare.outstandingUact,
        vaultAkt: compare.vaultUakt,
        collateralRatio: compare.collateralRatio,
        totalAktBurnedForAct: compare.totalUaktBurnedForUact,
        dailyAktBurnedForAct: daily(compare.totalUaktBurnedForUact, secondCompare.totalUaktBurnedForUact),
        totalActMinted: compare.totalUactMinted,
        dailyActMinted: daily(compare.totalUactMinted, secondCompare.totalUactMinted),
        totalActBurnedForAkt: compare.totalUactBurnedForUakt,
        dailyActBurnedForAkt: daily(compare.totalUactBurnedForUakt, secondCompare.totalUactBurnedForUakt),
        totalAktReminted: compare.totalUaktReminted,
        dailyAktReminted: daily(compare.totalUaktReminted, secondCompare.totalUaktReminted),
        netAktBurned: compare.totalUaktBurnedForUact - compare.totalUaktReminted,
        dailyNetAktBurned: daily(
          compare.totalUaktBurnedForUact - compare.totalUaktReminted,
          secondCompare.totalUaktBurnedForUact - secondCompare.totalUaktReminted
        )
      }
    };
  }

  @Memoize({ ttlInSeconds: minutesToSeconds(5) })
  private async getAktPrice(): Promise<number> {
    try {
      const marketData = await this.getMarketData("akash-network");
      return marketData.price;
    } catch {
      return 0;
    }
  }

  @Memoize({ ttlInSeconds: minutesToSeconds(5) })
  async getBmeStatusHistory(): Promise<BmeStatusHistoryResponse> {
    const rows = await this.statsRepository.findBmeStatusHistory();

    return rows.map(row => ({
      height: row.height,
      date: row.date,
      previousStatus: row.previousStatus,
      newStatus: row.newStatus,
      collateralRatio: row.collateralRatio
    }));
  }

  @Memoize({ ttlInSeconds: minutesToSeconds(5) })
  async getChainStats() {
    const bondedTokensAsPromised = runOrLog(async () => {
      const stakingPool = await this.cosmosHttpService.getStakingPool();

      return parseInt(stakingPool.bonded_tokens);
    }, 0);

    const totalSupplyAsPromised = runOrLog(async () => {
      const supply = await this.cosmosHttpService.getBankSupply();

      return parseInt(supply.find(x => x.denom === "uakt")?.amount || "0");
    }, 0);

    const communityPoolAsPromised = runOrLog(async () => {
      const pool = await this.cosmosHttpService.getCommunityPool();

      return parseFloat(pool.find(x => x.denom === "uakt")?.amount || "0");
    }, 0);

    const inflationAsPromised = runOrLog(async () => {
      return await this.cosmosHttpService.getInflation();
    }, 0);

    const communityTaxAsPromised = runOrLog(async () => {
      const params = await this.cosmosHttpService.getDistributionParams();

      return parseFloat(params.community_tax || "0");
    }, 0);

    const [bondedTokens, totalSupply, communityPool, inflation, communityTax] = await Promise.all([
      bondedTokensAsPromised,
      totalSupplyAsPromised,
      communityPoolAsPromised,
      inflationAsPromised,
      communityTaxAsPromised
    ]);

    let stakingAPR: number | undefined;
    if (bondedTokens && bondedTokens > 0 && inflation && communityTax && totalSupply) {
      stakingAPR = (inflation * (1 - communityTax) * totalSupply) / bondedTokens;
    }

    return {
      bondedTokens,
      totalSupply,
      communityPool,
      inflation,
      stakingAPR
    };
  }

  async getLegacyNetworkCapacity() {
    const capacity = await this.readNetworkCapacity("/v1/dashboard-data");

    return {
      activeProviderCount: capacity.activeProviderCount,
      activeCPU: capacity.resources.cpu.active,
      pendingCPU: capacity.resources.cpu.pending,
      availableCPU: capacity.resources.cpu.available,
      totalCPU: capacity.resources.cpu.total,

      activeGPU: capacity.resources.gpu.active,
      pendingGPU: capacity.resources.gpu.pending,
      availableGPU: capacity.resources.gpu.available,
      totalGPU: capacity.resources.gpu.total,

      activeMemory: capacity.resources.memory.active,
      pendingMemory: capacity.resources.memory.pending,
      availableMemory: capacity.resources.memory.available,
      totalMemory: capacity.resources.memory.total,

      activeEphemeralStorage: capacity.resources.storage.ephemeral.active,
      pendingEphemeralStorage: capacity.resources.storage.ephemeral.pending,
      availableEphemeralStorage: capacity.resources.storage.ephemeral.available,
      totalEphemeralStorage: capacity.resources.storage.ephemeral.total,

      activePersistentStorage: capacity.resources.storage.persistent.active,
      pendingPersistentStorage: capacity.resources.storage.persistent.pending,
      availablePersistentStorage: capacity.resources.storage.persistent.available,
      totalPersistentStorage: capacity.resources.storage.persistent.total,

      activeStorage: capacity.resources.storage.total.active,
      pendingStorage: capacity.resources.storage.total.pending,
      availableStorage: capacity.resources.storage.total.available,
      totalStorage: capacity.resources.storage.total.total
    };
  }

  async getNetworkCapacity(): Promise<NetworkCapacity> {
    return await this.readNetworkCapacity("/v1/network-capacity");
  }

  private async readNetworkCapacity(route: string): Promise<NetworkCapacity> {
    return await this.providerInventoryDelegationService.read({
      flag: FeatureFlags.PROVIDER_INVENTORY_NETWORK_CAPACITY,
      route,
      fromProviderInventory: () => this.getNetworkCapacityFromProviderInventory(),
      fromLegacy: () => this.getNetworkCapacityFromChain()
    });
  }

  @Memoize({ ttlInSeconds: 15 })
  private async getNetworkCapacityFromProviderInventory(): Promise<NetworkCapacity> {
    return fromInventoryNetworkCapacity(
      await this.providerInventoryCapacityHttpService.findNetworkCapacity({ graceMinutes: this.dashboardConfig.PROVIDER_UPTIME_GRACE_PERIOD_MINUTES })
    );
  }

  @Memoize({ ttlInSeconds: 15 })
  private async getNetworkCapacityFromChain(): Promise<NetworkCapacity> {
    const providers = await this.statsRepository.findActiveProvidersWithSnapshots();

    const filteredProviders = uniqBy(providers, provider => provider.hostUri);
    const stats = {
      cpu: buildStatItem(0, 0, 0),
      gpu: buildStatItem(0, 0, 0),
      memory: buildStatItem(0, 0, 0),
      storage: {
        ephemeral: buildStatItem(0, 0, 0),
        persistent: buildStatItem(0, 0, 0),
        total: buildStatItem(0, 0, 0)
      }
    };

    await forEachInChunks(
      filteredProviders,
      provider => {
        stats.cpu.active += provider.lastSuccessfulSnapshot.activeCPU || 0;
        stats.cpu.pending += provider.lastSuccessfulSnapshot.pendingCPU || 0;
        stats.cpu.available += provider.lastSuccessfulSnapshot.availableCPU || 0;
        stats.cpu.total = stats.cpu.active + stats.cpu.pending + stats.cpu.available;

        stats.gpu.active += provider.lastSuccessfulSnapshot.activeGPU || 0;
        stats.gpu.pending += provider.lastSuccessfulSnapshot.pendingGPU || 0;
        stats.gpu.available += provider.lastSuccessfulSnapshot.availableGPU || 0;
        stats.gpu.total = stats.gpu.active + stats.gpu.pending + stats.gpu.available;

        stats.memory.active += provider.lastSuccessfulSnapshot.activeMemory || 0;
        stats.memory.pending += provider.lastSuccessfulSnapshot.pendingMemory || 0;
        stats.memory.available += provider.lastSuccessfulSnapshot.availableMemory || 0;
        stats.memory.total = stats.memory.active + stats.memory.pending + stats.memory.available;

        stats.storage.ephemeral.active += provider.lastSuccessfulSnapshot.activeEphemeralStorage || 0;
        stats.storage.ephemeral.pending += provider.lastSuccessfulSnapshot.pendingEphemeralStorage || 0;
        stats.storage.ephemeral.available += provider.lastSuccessfulSnapshot.availableEphemeralStorage || 0;
        stats.storage.ephemeral.total = stats.storage.ephemeral.active + stats.storage.ephemeral.pending + stats.storage.ephemeral.available;

        stats.storage.persistent.active += provider.lastSuccessfulSnapshot.activePersistentStorage || 0;
        stats.storage.persistent.pending += provider.lastSuccessfulSnapshot.pendingPersistentStorage || 0;
        stats.storage.persistent.available += provider.lastSuccessfulSnapshot.availablePersistentStorage || 0;
        stats.storage.persistent.total = stats.storage.persistent.active + stats.storage.persistent.pending + stats.storage.persistent.available;
      },
      { maxTimeSpentPerChunk: 15 }
    );

    stats.storage.total.active = stats.storage.ephemeral.active + stats.storage.persistent.active;
    stats.storage.total.pending = stats.storage.ephemeral.pending + stats.storage.persistent.pending;
    stats.storage.total.available = stats.storage.ephemeral.available + stats.storage.persistent.available;
    stats.storage.total.total = stats.storage.ephemeral.total + stats.storage.persistent.total;

    return {
      resources: stats,
      activeProviderCount: filteredProviders.length
    };
  }

  @Memoize({ ttlInSeconds: minutesToSeconds(5) })
  async getMarketData(coin: MarketDataParams["coin"] | "akt") {
    const result = await this.denomExchangeService.getExchangeRateToUSD(coin);
    return result;
  }

  async convertToFiatAmount(amount: number, denom: MarketDataParams["coin"]): Promise<number> {
    const marketData = await this.getMarketData(denom);
    return amount * marketData.price;
  }

  readonly getLeasesDuration = memoizeAsync(
    (owner: LeasesDurationParams["owner"], query: LeasesDurationQuery) => this.getLeasesDurationUncached(owner, query),
    {
      cacheItemLimit: 100,
      ttl: minutesToSeconds(5) * 1000,
      getCacheKey: (owner, query) => JSON.stringify([owner, query.dseq, query.startDate.toISOString(), query.endDate.toISOString()]),
      name: "StatsService#getLeasesDuration"
    }
  );

  private async getLeasesDurationUncached(owner: LeasesDurationParams["owner"], query: LeasesDurationQuery): Promise<LeasesDurationResponse> {
    const closedLeases = await this.statsRepository.findClosedLeases(owner, query, { limit: MAX_LEASES_DURATION_RESULTS + 1 });
    assert(
      closedLeases.length <= MAX_LEASES_DURATION_RESULTS,
      400,
      `More than ${MAX_LEASES_DURATION_RESULTS} closed leases match. Narrow the date range or filter by dseq.`
    );

    const leases = closedLeases.map(x => ({
      dseq: x.dseq,
      oseq: x.oseq,
      gseq: x.gseq,
      provider: x.providerAddress,
      startHeight: x.createdHeight,
      startDate: x.createdBlock.datetime.toISOString(),
      closedHeight: x.closedHeight as number,
      closedDate: x.closedBlock.datetime.toISOString(),
      durationInBlocks: (x.closedHeight as number) - x.createdHeight,
      durationInSeconds: differenceInSeconds(x.closedBlock.datetime, x.createdBlock.datetime),
      durationInHours: differenceInSeconds(x.closedBlock.datetime, x.createdBlock.datetime) / 3600
    }));

    const totalSeconds = leases.map(x => x.durationInSeconds).reduce((a, b) => a + b, 0);

    return {
      leaseCount: leases.length,
      totalDurationInSeconds: totalSeconds,
      totalDurationInHours: totalSeconds / 3600,
      leases
    };
  }
}

function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function splitIntoDays(from: Block, to: Block, days: Day[]): SpendWindow[] {
  return days.flatMap(day => {
    const firstBlockHeight = Math.max(from.height + 1, day.firstBlockHeight);
    const lastBlockHeight = Math.min(to.height, day.lastBlockHeight ?? to.height);

    if (firstBlockHeight > lastBlockHeight) return [];

    return [
      {
        firstBlockHeight,
        lastBlockHeight,
        aktPrice: day.aktPrice ?? null,
        startsAt: max([from.datetime, day.date]),
        endsAt: min([to.datetime, addHours(day.date, 24)])
      }
    ];
  });
}

function stripLeadingZeros(stats: DateValue[]): DateValue[] {
  const firstWithValue = stats.findIndex(x => x.value > 0);
  return firstWithValue >= 0 ? stats.slice(firstWithValue) : stats;
}

function toRelativeValues(stats: DateValue[]): DateValue[] {
  return stats.map((dataPoint, index) => ({
    date: dataPoint.date,
    value: dataPoint.value - (index > 0 ? stats[index - 1].value : 0)
  }));
}

function toSinkPeriodData(totals: SinkDashboardTotalsRow, previousTotals: SinkDashboardTotalsRow): SinkPeriodData {
  return {
    date: totals.date.toISOString(),
    mintedUakt: totals.mintedUakt,
    dailyMintedUakt: totals.mintedUakt - previousTotals.mintedUakt,
    mintedTransfers: totals.mintedTransfers,
    dailyMintedTransfers: totals.mintedTransfers - previousTotals.mintedTransfers,
    pendingUakt: totals.pendingUakt,
    pendingTransfers: totals.pendingTransfers,
    voidedUakt: totals.voidedUakt,
    voidedTransfers: totals.voidedTransfers,
    refundPendingUakt: totals.refundPendingUakt,
    refundPendingTransfers: totals.refundPendingTransfers,
    refundedUakt: totals.refundedUakt,
    refundedTransfers: totals.refundedTransfers,
    uniqueSenders: totals.uniqueSenders,
    medianSecondsToMint: totals.medianSecondsToMint
  };
}

const SINK_UNBONDING_DAY_KEYS: Record<SinkUnbondingDailyAmountRow["series"], Exclude<keyof SinkUnbondingsDay, "date">> = {
  unbondStarted: "unbondStartedUakt",
  unbondCompleting: "unbondCompletingUakt",
  cancelled: "cancelledUakt",
  sentToSolana: "sentToSolanaUakt",
  sentBySendersWhoUnbonded: "sentBySendersWhoUnbondedUakt"
};

function toSinkUnbondingDays(dailyAmounts: SinkUnbondingDailyAmountRow[]): SinkUnbondingsDay[] {
  if (!dailyAmounts.length) return [];

  const dates = dailyAmounts.map(row => row.date).sort();
  const days = eachUtcDay(dates[0], dates[dates.length - 1]).map(date => ({
    date,
    unbondStartedUakt: 0,
    unbondCompletingUakt: 0,
    cancelledUakt: 0,
    sentToSolanaUakt: 0,
    sentBySendersWhoUnbondedUakt: 0
  }));
  const daysByDate = new Map(days.map(day => [day.date, day]));

  for (const row of dailyAmounts) {
    const day = daysByDate.get(row.date);
    if (day) day[SINK_UNBONDING_DAY_KEYS[row.series]] += row.amountUakt;
  }

  return days;
}

function toSinkUnbondingMilestones(milestones: readonly SinkMigrationMilestone[], rows: SinkUnbondingMilestoneRow[]): SinkUnbondingsMilestone[] {
  const rowsByHeight = new Map(rows.map(row => [row.height, row]));

  return milestones.map(({ key, label, height }) => {
    const row = rowsByHeight.get(height);
    return {
      key,
      label,
      height,
      date: row?.datetime ? new Date(row.datetime).toISOString() : null,
      unbondedSinceUakt: row?.unbondedUakt ?? 0,
      delegatorsSince: row?.delegators ?? 0
    };
  });
}

function toSinkUnbondingCohorts(milestones: readonly SinkMigrationMilestone[], rows: SinkUnbondingCohortRow[]): SinkUnbondingsCohort[] {
  if (!milestones.length) return [];

  const rowsByMilestonesReached = new Map(rows.map(row => [row.milestonesReached, row]));
  const cohortStarts = [null, ...milestones.map(milestone => milestone.key)];

  return cohortStarts.map((firstUnbondedAfter, milestonesReached) => {
    const row = rowsByMilestonesReached.get(milestonesReached);
    return {
      firstUnbondedAfter,
      delegators: row?.delegators ?? 0,
      unbondedUakt: row?.unbondedUakt ?? 0,
      liquidUakt: row?.liquidUakt ?? 0,
      senders: row?.senders ?? 0,
      sentUakt: row?.sentUakt ?? 0,
      sentFromLiquidUakt: row?.sentFromLiquidUakt ?? 0
    };
  });
}

function eachUtcDay(firstDate: string, lastDate: string): string[] {
  const dates: string[] = [];
  for (const day = new Date(`${firstDate}T00:00:00Z`); day.toISOString().slice(0, 10) <= lastDate; day.setUTCDate(day.getUTCDate() + 1)) {
    dates.push(day.toISOString().slice(0, 10));
  }

  return dates;
}

function buildStatItem(active: number, pending: number, available: number): StatsItem {
  return {
    active,
    pending,
    available,
    total: active + pending + available
  };
}
