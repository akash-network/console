import { z } from "@hono/zod-openapi";

function blankToUndefined(value: unknown): unknown {
  return typeof value === "string" && value.trim() === "" ? undefined : value;
}

export const envSchema = z.object({
  PROVIDER_UPTIME_GRACE_PERIOD_MINUTES: z
    .number()
    .optional()
    .default(3 * 60),
  PROVIDER_INVENTORY_API_URL: z.string().url(),
  PROVIDER_INVENTORY_REQUEST_TIMEOUT_MS: z.preprocess(blankToUndefined, z.coerce.number().int().positive().default(10_000))
});

export type ProviderConfig = z.infer<typeof envSchema>;
