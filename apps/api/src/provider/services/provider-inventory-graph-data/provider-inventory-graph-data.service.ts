import { minutesToSeconds } from "date-fns";
import { inject, singleton } from "tsyringe";

import { Memoize, memoizeAsync } from "@src/caching/helpers";
import { PROVIDER_CONFIG, type ProviderConfig } from "@src/provider/providers/config.provider";
import {
  fromProviderDailyStats,
  type ProviderGraphData,
  sumResourceUsage,
  toProviderGraphData
} from "@src/provider/services/provider-graph-data/provider-graph-data.mapper";
import {
  type GpuDailyStats,
  type ProviderDailyStats,
  ProviderInventoryHistoryHttpService
} from "@src/provider/services/provider-inventory-history-http/provider-inventory-history-http.service";
import type { ProviderStatsKey } from "@src/types";

/** Mainnet-2 genesis, before which no provider was ever recorded. */
export const NETWORK_HISTORY_START_DATE = "2021-03-08";

const GPU_BREAKDOWN_CACHE_ENTRIES = 50;

export interface GpuBreakdownWindow {
  vendor?: string;
  model?: string;
  startDate: string;
  endDate: string;
}

@singleton()
export class ProviderInventoryGraphDataService {
  readonly #historyHttpService: ProviderInventoryHistoryHttpService;
  readonly #config: ProviderConfig;

  constructor(historyHttpService: ProviderInventoryHistoryHttpService, @inject(PROVIDER_CONFIG) config: ProviderConfig) {
    this.#historyHttpService = historyHttpService;
    this.#config = config;
  }

  async getProviderGraphData(dataName: ProviderStatsKey): Promise<ProviderGraphData> {
    const days = await this.findProviderDays();

    return toProviderGraphData(days.map(fromProviderDailyStats), dataName);
  }

  async getGpuUtilization() {
    const snapshots = (await this.findGpuProviderDays()).map(day => ({
      date: toUtcMidnight(day.date),
      value: calculateGpuUtilization(day)
    }));

    return {
      currentValue: snapshots[snapshots.length - 1]?.value ?? 0,
      compareValue: snapshots[snapshots.length - 2]?.value ?? 0,
      snapshots
    };
  }

  readonly getGpuBreakdown = memoizeAsync(
    async ({ vendor, model, startDate, endDate }: GpuBreakdownWindow) => {
      const rows = await this.#historyHttpService.findGpuDailyStats({ from: startDate, to: endDate, vendor, model });

      return rows.map(toGpuBreakdownRow);
    },
    {
      cacheItemLimit: GPU_BREAKDOWN_CACHE_ENTRIES,
      ttl: minutesToSeconds(5) * 1000,
      getCacheKey: query => JSON.stringify([query.vendor, query.model, query.startDate, query.endDate]),
      name: "ProviderInventoryGraphDataService#getGpuBreakdown"
    }
  );

  @Memoize({ ttlInSeconds: minutesToSeconds(5) })
  private async findProviderDays(): Promise<ProviderDailyStats[]> {
    return await this.#historyHttpService.findProviderDailyStats({
      from: NETWORK_HISTORY_START_DATE,
      to: todayInUtc(),
      dayEndGraceMinutes: this.#config.PROVIDER_UPTIME_GRACE_PERIOD_MINUTES
    });
  }

  @Memoize({ ttlInSeconds: minutesToSeconds(5) })
  private async findGpuProviderDays(): Promise<ProviderDailyStats[]> {
    return await this.#historyHttpService.findProviderDailyStats({ from: NETWORK_HISTORY_START_DATE, to: todayInUtc(), gpuProvidersOnly: true });
  }
}

function calculateGpuUtilization({ gpu }: ProviderDailyStats): number {
  const totalGpus = sumResourceUsage(gpu);

  return totalGpus === 0 ? 0 : Math.round(((gpu.active + gpu.pending) * 100 * 100) / totalGpus) / 100;
}

function toGpuBreakdownRow(row: GpuDailyStats) {
  return {
    date: toUtcMidnight(row.date),
    vendor: row.vendor,
    model: row.model,
    providerCount: row.providerCount,
    nodeCount: row.nodeCount,
    totalGpus: row.totalGpus,
    leasedGpus: row.leasedGpus,
    gpuUtilization: row.utilization
  };
}

function toUtcMidnight(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

function todayInUtc(): string {
  return new Date().toISOString().slice(0, 10);
}
