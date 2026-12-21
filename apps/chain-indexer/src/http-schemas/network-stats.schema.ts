import { z } from "@hono/zod-openapi";

const DEFAULT_DAYS = 30;
const MAX_DAYS = 365;

export const GetNetworkStatsQuerySchema = z.object({
  days: z.coerce.number().int().min(0).max(MAX_DAYS).optional().default(DEFAULT_DAYS).openapi({
    description: "Number of most recent closed UTC days to include",
    example: DEFAULT_DAYS,
    default: DEFAULT_DAYS,
    maximum: MAX_DAYS
  })
});

const ActiveResourcesSchema = z.object({
  cpuUnits: z.number(),
  gpuUnits: z.number(),
  memoryBytes: z.number(),
  ephemeralStorageBytes: z.number(),
  persistentStorageBytes: z.number()
});

/** Spend totals are exact 18-decimal amounts in u-denoms, so they travel as strings. */
const SpentByDenomSchema = z.object({
  uakt: z.string(),
  uusdc: z.string(),
  uact: z.string()
});

export const NetworkDaySchema = z.object({
  date: z.string(),
  closeHeight: z.number(),
  activeLeaseCount: z.number(),
  totalLeaseCount: z.number(),
  totalTransactionCount: z.number().openapi({ description: "Transactions in every block through this day's close" }),
  dailyLeaseCount: z.number(),
  activeProviderCount: z.number(),
  active: ActiveResourcesSchema,
  totalSpent: SpentByDenomSchema,
  dailySpent: SpentByDenomSchema,
  dailyUsdSpent: z.string().nullable(),
  totalUsdSpent: z.string().openapi({
    description: "Cumulative USD spend through this day's close; a day without an AKT price counts its stablecoin spend only"
  })
});

export const GetNetworkStatsResponseSchema = z.object({
  data: z.object({
    height: z.number(),
    datetime: z.string(),
    activeLeaseCount: z.number(),
    totalLeaseCount: z.number(),
    transactionCount: z.number().openapi({ description: "Transactions in every block through the aggregation height" }),
    activeProviderCount: z.number(),
    active: ActiveResourcesSchema,
    totalSpent: SpentByDenomSchema,
    totalUsdSpent: z.string().openapi({
      description: "Cumulative USD spend as of the aggregation height: the closed days plus the open day priced at its own AKT close"
    }),
    daily: z.array(NetworkDaySchema)
  })
});

const DEFAULT_INTRADAY_HOURS = 24;
const MAX_INTRADAY_HOURS = 72;
const DEFAULT_BUCKET_MINUTES = 10;
const MAX_BUCKET_MINUTES = 1440;
export const MAX_INTRADAY_POINTS = 500;

/** The window starts mid-bucket and ends in the newest one, so it can touch a bucket more than it spans. */
function countIntradayBuckets(hours: number, bucketMinutes: number) {
  return Math.ceil((hours * 60) / bucketMinutes) + 1;
}

export const ListIntradayNetworkStatsQuerySchema = z
  .object({
    hours: z.coerce.number().int().min(1).max(MAX_INTRADAY_HOURS).optional().default(DEFAULT_INTRADAY_HOURS).openapi({
      description: "Hours before the newest block to cover; per-block totals are kept for the last three days",
      example: DEFAULT_INTRADAY_HOURS,
      default: DEFAULT_INTRADAY_HOURS,
      maximum: MAX_INTRADAY_HOURS
    }),
    bucketMinutes: z.coerce.number().int().min(1).max(MAX_BUCKET_MINUTES).optional().default(DEFAULT_BUCKET_MINUTES).openapi({
      description: `Minutes each point covers; the buckets \`hours\` touches, counting the partial ones at either end, can make at most ${MAX_INTRADAY_POINTS} points`,
      example: DEFAULT_BUCKET_MINUTES,
      default: DEFAULT_BUCKET_MINUTES,
      maximum: MAX_BUCKET_MINUTES
    })
  })
  .refine(({ hours, bucketMinutes }) => countIntradayBuckets(hours, bucketMinutes) <= MAX_INTRADAY_POINTS, {
    message: `Widen the bucket: at most ${MAX_INTRADAY_POINTS} points are served`,
    path: ["bucketMinutes"]
  });

export const IntradayNetworkPointSchema = z.object({
  time: z.string().openapi({ description: "The start of the bucket, aligned to whole multiples of the bucket since 2000-01-01 UTC" }),
  height: z.number().openapi({ description: "The last block in the bucket, whose totals the point carries" }),
  datetime: z.string(),
  activeLeaseCount: z.number(),
  totalLeaseCount: z.number(),
  totalTransactionCount: z.number(),
  active: ActiveResourcesSchema,
  totalSpent: SpentByDenomSchema
});

export const ListIntradayNetworkStatsResponseSchema = z.object({
  data: z.object({
    points: z.array(IntradayNetworkPointSchema).openapi({ description: "Oldest first; a bucket without a block has no point" })
  })
});

export type GetNetworkStatsQuery = z.infer<typeof GetNetworkStatsQuerySchema>;
export type GetNetworkStatsResponse = z.infer<typeof GetNetworkStatsResponseSchema>;
export type NetworkDay = z.infer<typeof NetworkDaySchema>;
export type ListIntradayNetworkStatsQuery = z.infer<typeof ListIntradayNetworkStatsQuerySchema>;
export type IntradayNetworkPoint = z.infer<typeof IntradayNetworkPointSchema>;
