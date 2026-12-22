import { z } from "@hono/zod-openapi";
import { inject, singleton } from "tsyringe";

import { PROVIDER_CONFIG, type ProviderConfig } from "@src/provider/providers/config.provider";

const ResourceUsageSchema = z.object({
  active: z.number(),
  pending: z.number(),
  available: z.number()
});

const ProviderDailyStatsResponseSchema = z.object({
  data: z.array(
    z.object({
      date: z.string(),
      providerCount: z.number().int(),
      nodeCount: z.number().int(),
      gpuNodeCount: z.number().int(),
      leaseCount: z.number().int(),
      deploymentCount: z.number().int(),
      cpu: ResourceUsageSchema,
      gpu: ResourceUsageSchema,
      memory: ResourceUsageSchema,
      ephemeralStorage: ResourceUsageSchema,
      persistentStorage: ResourceUsageSchema
    })
  )
});

const GpuDailyStatsResponseSchema = z.object({
  data: z.array(
    z.object({
      date: z.string(),
      vendor: z.string(),
      model: z.string(),
      providerCount: z.number().int(),
      nodeCount: z.number().int(),
      totalGpus: z.number().int(),
      leasedGpus: z.number().int(),
      utilization: z.number()
    })
  )
});

export type ResourceUsage = z.infer<typeof ResourceUsageSchema>;
export type ProviderDailyStats = z.infer<typeof ProviderDailyStatsResponseSchema>["data"][number];
export type GpuDailyStats = z.infer<typeof GpuDailyStatsResponseSchema>["data"][number];

export interface DailyStatsWindow {
  from: string;
  to: string;
}

export const MAX_DAILY_STATS_WINDOW_DAYS = 400;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

@singleton()
export class ProviderInventoryHistoryHttpService {
  readonly #config: ProviderConfig;

  constructor(@inject(PROVIDER_CONFIG) config: ProviderConfig) {
    this.#config = config;
  }

  async findProviderDailyStats(query: DailyStatsWindow & { dayEndGraceMinutes?: number; gpuProvidersOnly?: boolean }): Promise<ProviderDailyStats[]> {
    const pages = await Promise.all(
      splitIntoWindows(query).map(async window => {
        const body = await this.#get("/v1/provider-daily-stats", {
          ...window,
          dayEndGraceMinutes: query.dayEndGraceMinutes,
          gpuProvidersOnly: query.gpuProvidersOnly
        });
        return ProviderDailyStatsResponseSchema.parse(body).data;
      })
    );

    return pages.flat();
  }

  async findGpuDailyStats(query: DailyStatsWindow & { vendor?: string; model?: string }): Promise<GpuDailyStats[]> {
    const pages = await Promise.all(
      splitIntoWindows(query).map(async window => {
        const body = await this.#get("/v1/gpu-daily-stats", { ...window, vendor: query.vendor, model: query.model });
        return GpuDailyStatsResponseSchema.parse(body).data;
      })
    );

    return pages.flat();
  }

  async #get(path: string, params: Record<string, string | number | boolean | undefined>): Promise<unknown> {
    const url = new URL(path, this.#config.PROVIDER_INVENTORY_API_URL);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    const response = await fetch(url, { signal: AbortSignal.timeout(this.#config.PROVIDER_INVENTORY_REQUEST_TIMEOUT_MS) });

    if (!response.ok) {
      throw new Error(`Provider inventory returned ${response.status} for ${url.pathname}${url.search}`);
    }

    return await response.json();
  }
}

export function splitIntoWindows({ from, to }: DailyStatsWindow): DailyStatsWindow[] {
  const lastDay = Date.parse(to);
  const windows: DailyStatsWindow[] = [];

  for (let windowStart = Date.parse(from); windowStart <= lastDay; windowStart += MAX_DAILY_STATS_WINDOW_DAYS * MS_PER_DAY) {
    const windowEnd = Math.min(windowStart + (MAX_DAILY_STATS_WINDOW_DAYS - 1) * MS_PER_DAY, lastDay);
    windows.push({ from: toIsoDate(windowStart), to: toIsoDate(windowEnd) });
  }

  return windows;
}

function toIsoDate(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}
