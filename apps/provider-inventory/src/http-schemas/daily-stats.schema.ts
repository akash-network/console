import { z } from "@hono/zod-openapi";

export const MAX_DAILY_STATS_WINDOW_DAYS = 400;
const MAX_DAY_END_GRACE_MINUTES = 24 * 60;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const DateRangeSchema = z.object({
  from: z.iso.date().openapi({ description: "First UTC day of the window (YYYY-MM-DD), inclusive", example: "2026-01-01", param: { required: true } }),
  to: z.iso.date().openapi({ description: "Last UTC day of the window (YYYY-MM-DD), inclusive", example: "2026-01-31", param: { required: true } }),
  dayEndGraceMinutes: z
    .preprocess(value => (value === "" ? undefined : value), z.coerce.number().int().nonnegative().max(MAX_DAY_END_GRACE_MINUTES).optional())
    .openapi({
      description:
        "Only count a provider on a day when it was last seen at most this many minutes before that day ended, or before now for today. Omit to count every provider seen that day",
      example: 180
    })
});

function isWithinWindow({ from, to }: { from: string; to: string }): boolean {
  const inclusiveDays = (Date.parse(to) - Date.parse(from)) / MS_PER_DAY + 1;
  return inclusiveDays >= 1 && inclusiveDays <= MAX_DAILY_STATS_WINDOW_DAYS;
}

const WINDOW_ERROR = { message: `from must not be after to, and the window cannot exceed ${MAX_DAILY_STATS_WINDOW_DAYS} days`, path: ["to"] };

export const ProviderDailyStatsRequestSchema = DateRangeSchema.extend({
  gpuProvidersOnly: z
    .enum(["true", "false"])
    .transform(value => value === "true")
    .optional()
    .openapi({ description: "Only count providers with at least one GPU node that day", example: "true" })
}).refine(isWithinWindow, WINDOW_ERROR);
export type ProviderDailyStatsRequest = z.infer<typeof ProviderDailyStatsRequestSchema>;

export const GpuDailyStatsRequestSchema = DateRangeSchema.extend({
  vendor: z.string().min(1).optional().openapi({ description: "GPU vendor, matched case-insensitively", example: "nvidia" }),
  model: z.string().min(1).optional().openapi({ description: "GPU model, matched case-insensitively", example: "h100" })
}).refine(isWithinWindow, WINDOW_ERROR);
export type GpuDailyStatsRequest = z.infer<typeof GpuDailyStatsRequestSchema>;

const ResourceUsageSchema = (unit: string) =>
  z.object({
    active: z.number().openapi({ description: `Leased, in ${unit}` }),
    pending: z.number().openapi({ description: `Reserved for leases being created, in ${unit}` }),
    available: z.number().openapi({ description: `Free to lease, in ${unit}` })
  });

const ProviderDailyStatsSchema = z.object({
  date: z.string().openapi({ description: "UTC day (YYYY-MM-DD)", example: "2026-01-01" }),
  providerCount: z.number().int().openapi({ description: "Providers counted that day, one per host URI", example: 83 }),
  nodeCount: z.number().int(),
  gpuNodeCount: z.number().int().openapi({ description: "Nodes reporting at least one allocatable GPU" }),
  leaseCount: z.number().int(),
  deploymentCount: z.number().int(),
  cpu: ResourceUsageSchema("millicores"),
  gpu: ResourceUsageSchema("GPUs"),
  memory: ResourceUsageSchema("bytes"),
  ephemeralStorage: ResourceUsageSchema("bytes"),
  persistentStorage: ResourceUsageSchema("bytes")
});

export const ProviderDailyStatsResponseSchema = z.object({
  data: z.array(ProviderDailyStatsSchema).openapi({ description: "One entry per day with recorded providers, oldest first" })
});
export type ProviderDailyStatsResponse = z.infer<typeof ProviderDailyStatsResponseSchema>;

const GpuDailyStatsSchema = z.object({
  date: z.string().openapi({ description: "UTC day (YYYY-MM-DD)", example: "2026-01-01" }),
  vendor: z.string().openapi({ description: "GPU vendor, or Unknown for GPU nodes that report no GPU details", example: "nvidia" }),
  model: z.string().openapi({ description: "GPU model, or Unknown for GPU nodes that report no GPU details", example: "h100" }),
  providerCount: z.number().int(),
  nodeCount: z.number().int(),
  totalGpus: z.number().int(),
  leasedGpus: z.number().int().openapi({ description: "GPUs of this model in use, never more than totalGpus" }),
  utilization: z.number().openapi({ description: "Leased share of the GPUs as a percentage, rounded to two decimals", example: 62.5 })
});

export const GpuDailyStatsResponseSchema = z.object({
  data: z.array(GpuDailyStatsSchema).openapi({ description: "One entry per day and GPU model, oldest first" })
});
export type GpuDailyStatsResponse = z.infer<typeof GpuDailyStatsResponseSchema>;
