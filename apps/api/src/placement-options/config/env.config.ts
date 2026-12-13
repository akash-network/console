import { z } from "@hono/zod-openapi";

export const envSchema = z.object({
  PROVIDER_INVENTORY_API_URL: z.string().url()
});

export type PlacementOptionsConfig = z.infer<typeof envSchema>;
