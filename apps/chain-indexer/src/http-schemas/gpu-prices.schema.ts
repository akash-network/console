import { z } from "@hono/zod-openapi";

export const DEFAULT_GPU_PRICE_HISTORY_DAYS = 30;

/** Bounds the rows one history reads, a year of daily rows for one gpu at most. */
export const MAX_GPU_PRICE_HISTORY_DAYS = 366;

/** Postgres has no year zero, so a date before this would fail its date cast instead of being refused as a bad request. */
const EARLIEST_DATE = "1970-01-01";

export const GPU_PRICE_KEY_DESCRIPTION =
  "Each bid is keyed by the gpu its provider offered in its resource offer and each lease by the bid it accepted, falling back to the single model the order asked for. Providers offer the model at the detail the order asked for, so `nvidia/a100` (an order asking for any A100 memory) stays apart from `nvidia/a100/ram/80Gi`. The pricing bot's leases are left out and its bids count only on its 100-cpu-unit pricing order, as in console-api.";

const DateSchema = z.iso.date().refine(value => value >= EARLIEST_DATE, `Must not be before ${EARLIEST_DATE}`);

export const ListGpuPriceHistoryQuerySchema = z.object({
  model: z
    .string()
    .min(1)
    .max(256)
    .regex(/^[\x21-\x7e]+$/, "Invalid gpu key")
    .openapi({
      description: "The gpu key `GET /v1/gpu-prices/models` lists, `vendor/model[/ram/<ram>][/interface/<interface>]`",
      example: "nvidia/h100/ram/80Gi"
    }),
  from: DateSchema.optional().openapi({
    description: `First UTC day of the window, inclusive; ${DEFAULT_GPU_PRICE_HISTORY_DAYS} days up to \`to\` when omitted`,
    example: "2026-11-21"
  }),
  to: DateSchema.optional().openapi({
    description: `Last UTC day of the window, inclusive; today when omitted. The window spans at most ${MAX_GPU_PRICE_HISTORY_DAYS} days`,
    example: "2026-12-20"
  })
});

export const GpuPriceStatsSchema = z
  .object({
    count: z.number().openapi({ description: "How many leases or bids the day had" }),
    gpuUnits: z.number().openapi({ description: "The gpus those orders request, the weights of the weighted average" }),
    min: z.number(),
    p25: z.number(),
    median: z.number(),
    p75: z.number(),
    max: z.number(),
    weightedAverage: z.number()
  })
  .openapi({ description: "USD per gpu per hour" });

export const GpuPriceDaySchema = z.object({
  date: z.string().openapi({ description: "The UTC day", example: "2026-12-20" }),
  leases: GpuPriceStatsSchema.nullable().openapi({ description: "The leases created that day; null without any" }),
  bids: GpuPriceStatsSchema.nullable().openapi({ description: "Every bid placed that day, losing ones included; null without any" })
});

export const ListGpuPriceHistoryResponseSchema = z.object({
  data: z.object({
    model: z.string(),
    from: z.string(),
    to: z.string(),
    days: z.array(GpuPriceDaySchema).openapi({ description: "Oldest first, only the days with a lease or a bid" })
  })
});

export const GpuPriceModelSchema = z.object({
  model: z.string().openapi({ description: "The gpu key to ask `GET /v1/gpu-prices/history` for", example: "nvidia/h100/ram/80Gi" }),
  vendor: z.string(),
  name: z.string().openapi({ example: "h100" }),
  ram: z.string().nullable().openapi({ description: "Null when the bids offered, or the orders asked for, any memory size", example: "80Gi" }),
  interface: z.string().nullable().openapi({ description: "Null when the bids offered, or the orders asked for, any interface", example: "sxm" }),
  firstDate: z.string().openapi({ description: "The first UTC day the gpu had a lease or a bid" }),
  latest: GpuPriceDaySchema.openapi({ description: "The last UTC day the gpu had a lease or a bid" })
});

export const ListGpuPriceModelsResponseSchema = z.object({
  data: z.object({
    models: z.array(GpuPriceModelSchema).openapi({ description: "Every gpu a bid offered or a single-model order asked for, by key" })
  })
});

export type ListGpuPriceHistoryQuery = z.infer<typeof ListGpuPriceHistoryQuerySchema>;
export type GpuPriceStats = z.infer<typeof GpuPriceStatsSchema>;
export type GpuPriceDay = z.infer<typeof GpuPriceDaySchema>;
export type GpuPriceModel = z.infer<typeof GpuPriceModelSchema>;
export type ListGpuPriceHistoryResponse = z.infer<typeof ListGpuPriceHistoryResponseSchema>;
