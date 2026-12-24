import { z } from "zod";

/** Treats an empty string as absent so `CHAIN_INDEXER_API_BASE_URL=` in an env file keeps delegation off. */
const emptyStringAsUndefined = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);

export const envSchema = z
  .object({
    CHAIN_INDEXER_API_BASE_URL: z.preprocess(emptyStringAsUndefined, z.string().url().optional()),
    /** A delegated request fails after this instead of hanging the legacy endpoint on an unresponsive api role. */
    CHAIN_INDEXER_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
    /** The bound for the background reads chain-indexer answers under its slow-route statement timeout (provider lease revenues, gpu deployment bids); keep it above that timeout. */
    CHAIN_INDEXER_SLOW_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
    /** Which indexer's database `CHAIN_INDEXER_POSTGRES_DB_URI` points at; unset means the legacy indexer's. */
    CHAIN_DB_SOURCE: z.preprocess(emptyStringAsUndefined, z.enum(["legacy-indexer", "chain-indexer"]).optional())
  })
  .refine(config => config.CHAIN_DB_SOURCE !== "chain-indexer" || !!config.CHAIN_INDEXER_API_BASE_URL, {
    message: "CHAIN_INDEXER_API_BASE_URL is required when CHAIN_DB_SOURCE is chain-indexer",
    path: ["CHAIN_INDEXER_API_BASE_URL"]
  });

export type ChainIndexerConfig = z.infer<typeof envSchema>;
