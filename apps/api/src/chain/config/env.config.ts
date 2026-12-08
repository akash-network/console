import { z } from "@hono/zod-openapi";

export const envSchema = z.object({
  CHAIN_INDEXER_POSTGRES_DB_URI: z.string(),
  REST_API_NODE_URL: z.string().url(),
  BOUNDED_CHAIN_QUERY_TIMEOUT_MS: z.coerce.number().int().positive().optional().default(30_000)
});
