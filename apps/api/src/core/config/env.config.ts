import { netConfig } from "@akashnetwork/net";
import { z } from "@hono/zod-openapi";

export const envSchema = z
  .object({
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).optional().default("info"),
    STD_OUT_LOG_FORMAT: z.enum(["json", "pretty"]).optional().default("json"),
    SQL_LOG_FORMAT: z.enum(["raw", "pretty"]).optional().default("raw"),
    FLUENTD_TAG: z.string().optional().default("pino"),
    FLUENTD_HOST: z.string().optional(),
    FLUENTD_PORT: z.coerce.number().optional().default(24224),
    NODE_ENV: z.enum(["development", "production", "test"]).optional().default("development"),
    POSTGRES_DB_URI: z.string(),
    /** Must bypass any transaction-mode pooler, because migrations hold a session-level advisory lock. */
    POSTGRES_MIGRATION_DB_URI: z.string().min(1).optional(),
    POSTGRES_BACKGROUND_JOBS_SCHEMA: z.string().optional().default("pgboss"),
    POSTGRES_BACKGROUND_JOBS_POOL_SIZE: z.coerce.number().optional().default(20),
    POSTGRES_BACKGROUND_JOBS_CONNECT_TIMEOUT: z.coerce.number().optional().default(3),
    POSTGRES_MAX_CONNECTIONS: z.coerce.number().optional().default(20),
    POSTGRES_CONNECT_TIMEOUT: z.coerce.number().optional().default(3),
    POSTGRES_IDLE_TIMEOUT: z.coerce.number().optional().default(120),
    POSTGRES_MAX_LIFETIME: z.coerce.number().optional().default(1800),
    /** Turn off behind a transaction-mode pooler whose `max_prepared_statements` is 0; when unset, a `prepare` in `POSTGRES_DB_URI` still applies. */
    POSTGRES_PREPARE: z
      .enum(["true", "false"])
      .transform(value => value === "true")
      .optional(),
    SEQUELIZE_POOL_MIN: z.coerce.number().optional().default(5),
    SEQUELIZE_POOL_MAX: z.coerce.number().optional().default(20),
    SEQUELIZE_POOL_IDLE: z.coerce.number().optional().default(30000),
    SEQUELIZE_POOL_ACQUIRE: z.coerce.number().optional().default(10000),
    SEQUELIZE_POOL_EVICT: z.coerce.number().optional().default(60000),
    SEQUELIZE_CONNECTION_TIMEOUT: z.coerce.number().optional().default(3000),
    SEQUELIZE_QUERY_MAX_ATTEMPTS: z.coerce.number().optional().default(3),
    SEQUELIZE_KEEP_ALIVE: z
      .enum(["true", "false"])
      .default("true")
      .transform(value => value === "true"),
    DRIZZLE_MIGRATIONS_FOLDER: z.string().optional().default("./drizzle"),
    DEPLOYMENT_ENV: z.string().optional().default("production"),
    NETWORK: z.enum(["mainnet", "testnet", "sandbox"]).default("mainnet"),
    AMPLITUDE_API_KEY: z.string(),
    UNLEASH_SERVER_API_URL: z.string().optional(),
    UNLEASH_SERVER_API_TOKEN: z.string().optional(),
    UNLEASH_APP_NAME: z.string().optional().default("console-api"),
    FEATURE_FLAGS_ENABLE_ALL: z
      .string()
      .default("false")
      .transform(value => value === "true"),
    AEP86_PROVIDER_VERIFICATION_ENABLED: z
      .string()
      .default("false")
      .transform(value => value === "true"),
    AEP86_PROVIDER_VERIFICATION_MAX_INDEXER_LAG_BLOCKS: z.number({ coerce: true }).int().nonnegative().default(2),
    REST_API_NODE_URL: z
      .string()
      .url()
      .default(() => netConfig.getBaseAPIUrl(process.env.NETWORK || "mainnet")),
    PORT: z.coerce.number().optional().default(3080),
    CORS_WEBSITE_URLS: z.string().default(["http://localhost:3000", "http://localhost:3001"].join(",")),
    SECRET_TOKEN: z.string().optional(), // private api token
    /** Rotated independently of SECRET_TOKEN. */
    INTERNAL_API_TOKEN: z.string().optional(),
    SERVER_ORIGIN: z.string().default("http://localhost:3080"),
    EVENTLOOP_MONITORING_ENABLED: z.coerce.boolean().default(false),
    CACHE_PRESSURE_MONITORING_ENABLED: z
      .enum(["true", "false"])
      .default("true")
      .transform(value => value === "true"),
    /** 0 turns the backoff off. */
    REPEATED_REFUSAL_LIMIT: z.coerce.number().int().min(0).optional().default(30),
    REPEATED_REFUSAL_WINDOW_SECONDS: z.coerce.number().int().positive().optional().default(600),
    REPEATED_REFUSAL_BACKOFF_SECONDS: z.coerce.number().int().positive().optional().default(300)
  })
  .superRefine((value, ctx) => {
    if (!value.FEATURE_FLAGS_ENABLE_ALL && (!value.UNLEASH_SERVER_API_URL || !value.UNLEASH_SERVER_API_TOKEN)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "UNLEASH_SERVER_API_URL and UNLEASH_SERVER_API_TOKEN are required when FEATURE_FLAGS_ENABLE_ALL is false"
      });
    }
  });

export type CoreConfig = z.infer<typeof envSchema>;
