import { z } from "@hono/zod-openapi";

export const envSchema = z.object({
  PROVIDER_UPTIME_GRACE_PERIOD_MINUTES: z
    .number()
    .optional()
    .default(3 * 60)
});

export type DashboardConfig = z.infer<typeof envSchema>;
