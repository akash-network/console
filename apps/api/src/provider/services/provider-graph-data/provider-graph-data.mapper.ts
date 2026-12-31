import { cloneDeep } from "lodash";

import type { ProviderDailyStats, ResourceUsage } from "@src/provider/services/provider-inventory-history-http/provider-inventory-history-http.service";
import type { ProviderStatsKey } from "@src/types";

export const emptyProviderGraphData = {
  currentValue: 0,
  compareValue: 0,
  snapshots: [] as {
    date: string;
    value: number;
  }[],
  now: {
    count: 0,
    storage: 0,
    cpu: 0,
    memory: 0,
    gpu: 0
  },
  compare: {
    count: 0,
    storage: 0,
    cpu: 0,
    memory: 0,
    gpu: 0
  }
};

export type ProviderGraphData = typeof emptyProviderGraphData;

export type ProviderDayTotals = { date: string } & Record<ProviderStatsKey, number>;

type LegacyProviderStats = { date: Date } & Record<ProviderStatsKey, number | string | null>;

export function toProviderGraphData(days: ProviderDayTotals[], dataName: ProviderStatsKey, now = new Date()): ProviderGraphData {
  const settledDays = dropTodayAroundMidnight(days, now);

  if (settledDays.length < 2) {
    return cloneDeep(emptyProviderGraphData);
  }

  const current = settledDays[settledDays.length - 1];
  const compare = settledDays[settledDays.length - 2];

  return {
    currentValue: current[dataName],
    compareValue: compare[dataName],
    snapshots: settledDays.map(day => ({ date: day.date, value: day[dataName] })),
    now: toMetrics(current),
    compare: toMetrics(compare)
  };
}

export function fromLegacyProviderStats(stats: LegacyProviderStats): ProviderDayTotals {
  return {
    date: stats.date.toISOString(),
    count: toNumber(stats.count),
    cpu: toNumber(stats.cpu),
    gpu: toNumber(stats.gpu),
    memory: toNumber(stats.memory),
    storage: toNumber(stats.storage)
  };
}

export function fromProviderDailyStats(stats: ProviderDailyStats): ProviderDayTotals {
  return {
    date: `${stats.date}T00:00:00.000Z`,
    count: stats.providerCount,
    cpu: sumResourceUsage(stats.cpu),
    gpu: sumResourceUsage(stats.gpu),
    memory: sumResourceUsage(stats.memory),
    storage: sumResourceUsage(stats.ephemeralStorage) + sumResourceUsage(stats.persistentStorage)
  };
}

export function sumResourceUsage({ active, pending, available }: ResourceUsage): number {
  return active + pending + available;
}

function toMetrics({ count, cpu, gpu, memory, storage }: ProviderDayTotals) {
  return { count, cpu, gpu, memory, storage };
}

function toNumber(value: number | string | null): number {
  return Number(value) || 0;
}

function dropTodayAroundMidnight(days: ProviderDayTotals[], now: Date): ProviderDayTotals[] {
  const isFirstMinutesOfDay = now.getUTCHours() === 0 && now.getUTCMinutes() <= 15;
  const lastDay = days[days.length - 1];

  if (isFirstMinutesOfDay && lastDay?.date.slice(0, 10) === now.toISOString().slice(0, 10)) {
    return days.slice(0, -1);
  }

  return days;
}
