import { z } from "zod";

const ONE_MINUTE = 60 * 1000;

/** postgres.js drops falsy startup parameters, so a blank value falls back to the default and a zero is refused outright. */
const postgresTimeoutInMs = (defaultValue: number) =>
  z.preprocess(value => (typeof value === "string" && value.trim() === "" ? undefined : value), z.coerce.number().int().positive().default(defaultValue));

export const envSchema = z.object({
  PROVIDER_INVENTORY_POSTGRES_URL: z.string(),
  POSTGRES_MAX_CONNECTIONS: z.coerce.number().int().min(1).default(20),
  POSTGRES_CONNECT_TIMEOUT: z.coerce.number().int().nonnegative().default(30),
  POSTGRES_IDLE_TIMEOUT: z.coerce.number().int().nonnegative().default(120),
  POSTGRES_MAX_LIFETIME: z.coerce.number().int().nonnegative().default(1800),
  POSTGRES_STATEMENT_TIMEOUT: postgresTimeoutInMs(60_000),
  POSTGRES_LOCK_TIMEOUT: postgresTimeoutInMs(10_000),
  POSTGRES_IDLE_IN_TRANSACTION_SESSION_TIMEOUT: postgresTimeoutInMs(60_000),
  DRIZZLE_MIGRATIONS_FOLDER: z.string().default("./drizzle"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  STD_OUT_LOG_FORMAT: z.enum(["json", "pretty"]).default("json"),
  SQL_LOG_FORMAT: z.enum(["raw", "pretty"]).default("raw"),
  PORT: z.coerce.number().int().nonnegative().default(3092),
  DISCOVERY_INTERVAL_MS: z.coerce
    .number()
    .nonnegative()
    .int()
    .default(10 * ONE_MINUTE),
  VERIFICATION_QUERY_CONCURRENCY: z.coerce.number().int().positive().default(20),
  MAX_CONCURRENT_STREAM_CONNECTIONS: z.coerce.number().positive().default(100),
  STREAM_RECONNECT_INITIAL_DELAY_MS: z.coerce.number().nonnegative().default(60_000),
  STREAM_RECONNECT_MAX_DELAY_MS: z.coerce
    .number()
    .nonnegative()
    .default(5 * ONE_MINUTE),
  STREAM_FIRST_MESSAGE_TIMEOUT_MS: z.coerce.number().nonnegative().default(10_000),
  STREAM_MIN_HEALTHY_LIFETIME_MS: z.coerce.number().nonnegative().default(ONE_MINUTE),
  STREAM_UPDATE_THROTTLE_MS: z.coerce.number().nonnegative().default(1000),
  REST_API_NODE_URL: z.string().url(),
  DEAD_PROVIDER_UPDATED_THRESHOLD_MS: z.coerce
    .number()
    .int()
    .nonnegative()
    .default(2 * 24 * 60 * ONE_MINUTE),
  OFFLINE_PROVIDER_RETRY_MAX_ATTEMPTS: z.coerce.number().int().positive().default(2),
  OFFLINE_PROVIDER_REDIAL_MIN_DELAY_MS: z.coerce.number().int().nonnegative().default(ONE_MINUTE),
  /** apps/api ignores outages not redialled within PROVIDER_OUTAGE_FRESHNESS_WINDOW_IN_H (3 h), so this plus one discovery interval must stay under it. */
  OFFLINE_PROVIDER_REDIAL_MAX_DELAY_MS: z.coerce
    .number()
    .int()
    .nonnegative()
    .default(2 * 60 * ONE_MINUTE),
  INCIDENT_RETENTION_DAYS: z.coerce.number().int().positive().default(32),
  INCIDENT_CLEANUP_INTERVAL_MS: z.coerce
    .number()
    .int()
    .nonnegative()
    .default(24 * 60 * ONE_MINUTE),
  PROVIDER_ENRICHMENT_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(30 * ONE_MINUTE),
  PROVIDER_ENRICHMENT_CONCURRENCY: z.coerce.number().int().positive().default(10),
  PROVIDER_ENRICHMENT_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  IP_GEOLOCATION_DATABASE_BASE_URL: z.string().url().default("https://download.db-ip.com/free"),
  IP_GEOLOCATION_DATABASE_DOWNLOAD_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(5 * ONE_MINUTE),
  PROVIDER_DAILY_STATS_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(15 * ONE_MINUTE)
});

export type EnvConfig = z.infer<typeof envSchema>;
