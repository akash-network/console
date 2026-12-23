import { z } from "zod";

import { DEFAULT_PARITY_CHECKS, PARITY_CHECK_NAMES } from "@src/parity/check-names";
import { REPLAYABLE_MODULES } from "@src/pipeline/modules";

const isBlankString = (value: unknown) => typeof value === "string" && value.trim() === "";

/** Treats a blank string as absent so `VAR=` and `VAR=" "` lines fall back to the default instead of coercing to 0. */
const emptyStringAsUndefined = (value: unknown) => (isBlankString(value) ? undefined : value);

const commaSeparatedList = z.preprocess(emptyStringAsUndefined, z.string().optional()).transform(value =>
  (value ?? "")
    .split(",")
    .map(item => item.trim())
    .filter(item => item.length > 0)
);

/** A writer session bound in milliseconds where 0 turns it off, so a blank value must fall back to the default rather than coerce to 0. */
const writerSessionTimeoutMs = (defaultMs: number) => z.preprocess(emptyStringAsUndefined, z.coerce.number().int().min(0).default(defaultMs));

const rawEnvSchema = z.object({
  INDEXER_ROLE: z.enum(["sync", "backfill", "api", "jobs"]).default("sync"),
  NETWORK: z.enum(["mainnet", "sandbox", "testnet"]).default("sandbox"),
  POSTGRES_DB_URI: z.string(),
  /** Comma-separated RPC endpoints. Defaults to the network's public endpoints from @akashnetwork/net. */
  RPC_NODE_ENDPOINTS: z.string().optional(),
  RPC_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  RPC_NODE_COOLDOWN_MS: z.coerce.number().int().positive().default(30_000),
  /** Wait before asking a node again for a height at the chain tip that it does not have yet. */
  RPC_TIP_RACE_RETRY_MS: z.coerce.number().int().positive().default(1_000),
  /** First height to sync when the database has no checkpoint yet. Defaults to the current chain tip. */
  SYNC_START_HEIGHT: z.preprocess(emptyStringAsUndefined, z.coerce.number().int().positive().optional()),
  SYNC_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(3_000),
  /** How often sync re-reads the chain tip beside block sync, so the block lag stays current through a long catch-up or a block stuck in retries. */
  SYNC_TIP_REFRESH_INTERVAL_MS: z.coerce.number().int().positive().default(15_000),
  /** `/v1/healthz` on the sync role fails once sync has neither committed a block nor confirmed it is at the tip for this long. */
  SYNC_LIVENESS_WINDOW_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(10 * 60 * 1_000),
  /** Per-statement bound on the writer roles' sessions (sync, backfill, jobs and the CLI scripts); 0 disables it, a blank value keeps the default. */
  WRITER_STATEMENT_TIMEOUT_MS: writerSessionTimeoutMs(10 * 60 * 1_000),
  /** Longest a writer waits for a lock before the wait fails and is retried; a wait behind a deferred-index restore is waited out without spending retries. */
  WRITER_LOCK_TIMEOUT_MS: writerSessionTimeoutMs(2 * 60 * 1_000),
  /** Terminates a writer session left idle inside an open transaction for this long. */
  WRITER_IDLE_IN_TRANSACTION_TIMEOUT_MS: writerSessionTimeoutMs(5 * 60 * 1_000),
  /**
   * Reconciles the validator set, delegations and unbonding against the chain once sync catches up to the tip
   * and this many blocks have passed since the last snapshot. Delegation shares can't be derived exactly from
   * messages, so this authoritative snapshot is what keeps them matching chain queries.
   */
  STAKING_SNAPSHOT_INTERVAL_BLOCKS: z.coerce.number().int().positive().default(1_000),
  /** Enables the periodic staking snapshot. Off leaves validators at their genesis and message-derived state. */
  STAKING_SNAPSHOT_ENABLED: z.preprocess(emptyStringAsUndefined, z.enum(["true", "false"]).default("true")).transform(value => value === "true"),
  /**
   * Enables the one-time genesis import (accounts, balances, validators, delegations) before the first block.
   * When on, a fresh sync must start at the network's genesis height or it is rejected as a mid-chain start.
   * Off preserves plain block/tx/message tailing from any height. Enum-transform rather than z.coerce.boolean(),
   * which treats the string "false" as true.
   */
  GENESIS_IMPORT: z.preprocess(emptyStringAsUndefined, z.enum(["true", "false"]).default("false")).transform(value => value === "true"),
  /**
   * Path to a genesis JSON file. When set, the import reads this instead of `/genesis_chunked`, which is
   * the practical way to seed a large mainnet genesis. The file's chain_id must still match the RPC node.
   */
  GENESIS_FILE: z.preprocess(emptyStringAsUndefined, z.string().optional()),
  /** Path to the JSON file of the chain's balances at the height its bank module began emitting coin events; mainnet needs it to seed balances. */
  BALANCE_SNAPSHOT_FILE: z.preprocess(emptyStringAsUndefined, z.string().optional()),
  /** First height of the backfill range (inclusive). Required when INDEXER_ROLE is "backfill". */
  BACKFILL_FROM_HEIGHT: z.preprocess(emptyStringAsUndefined, z.coerce.number().int().positive().optional()),
  /** Last height of the backfill range (inclusive). Required when INDEXER_ROLE is "backfill". */
  BACKFILL_TO_HEIGHT: z.preprocess(emptyStringAsUndefined, z.coerce.number().int().positive().optional()),
  /** How many blocks the backfill fetches from RPC in parallel. */
  BACKFILL_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(10),
  /** How many blocks the backfill commits per Postgres transaction. */
  BACKFILL_BATCH_SIZE: z.coerce.number().int().min(1).max(1_000).default(200),
  /**
   * Replays the range from BACKFILL_FROM_HEIGHT even when its checkpoint says complete. A replay
   * fills message bodies that were null (e.g. dead-lettered types registered since) and clears
   * healed dead letters; already-decoded rows are left untouched.
   */
  BACKFILL_REPLAY: z.preprocess(emptyStringAsUndefined, z.enum(["true", "false"]).default("false")).transform(value => value === "true"),
  /**
   * Drops the secondary indexes no writer needs before the run and leaves them dropped, so a multi-range
   * mainnet backfill builds them once: the first run without this flag (any backfill or the sync role)
   * recreates them before doing anything else.
   */
  BACKFILL_DEFER_INDEXES: z.preprocess(emptyStringAsUndefined, z.enum(["true", "false"]).default("false")).transform(value => value === "true"),
  /**
   * Fetches the range into the raw block archive without decoding or committing anything, so several
   * Jobs over disjoint ranges can build the archive in parallel against different RPC nodes before one
   * ordered backfill fills the database from it.
   */
  BACKFILL_ARCHIVE_ONLY: z.preprocess(emptyStringAsUndefined, z.enum(["true", "false"]).default("false")).transform(value => value === "true"),
  /**
   * Turns the run into a module replay: only this module's writers run, under the `replay:<module>` stream,
   * while live sync leaves the module to the replay and takes it back at the handoff. BACKFILL_TO_HEIGHT is
   * then optional; a replay without it catches up to the sync checkpoint and hands off there.
   */
  BACKFILL_MODULE: z.preprocess(emptyStringAsUndefined, z.enum(REPLAYABLE_MODULES).optional()),
  /** Truncates the module's tables before a module replay starts, so the rewrite is from scratch rather than layered over existing rows. */
  BACKFILL_RESET_MODULE: z.preprocess(emptyStringAsUndefined, z.enum(["true", "false"]).default("false")).transform(value => value === "true"),
  /** GCS bucket for the raw block archive. Unset disables archiving entirely (sync skips appends, backfill reads straight from RPC). */
  ARCHIVE_BUCKET: z.preprocess(emptyStringAsUndefined, z.string().optional()),
  /**
   * Overrides the GCS API endpoint for local emulators (e.g. fake-gcs-server). The SDK's own
   * STORAGE_EMULATOR_HOST is not honored here: it switches the SDK to unprefixed request paths
   * that fake-gcs-server rejects, while the apiEndpoint option keeps standard JSON API paths.
   */
  ARCHIVE_STORAGE_API_ENDPOINT: z.preprocess(emptyStringAsUndefined, z.string().url().optional()),
  /** Decoded message bodies above this serialized size are stored as null to keep pathological messages out of Postgres. */
  MESSAGE_BODY_MAX_BYTES: z.coerce.number().int().positive().default(65_536),
  /** How many of the highest-balance accounts `npm run reconcile` checks against the chain. Unset defers to the service default. */
  RECONCILE_SAMPLE_SIZE: z.preprocess(emptyStringAsUndefined, z.coerce.number().int().positive().optional()),
  /** CoinGecko coin id whose daily USD close feeds `daily_prices` (every Akash network prices in AKT); set it empty to disable the price job. */
  PRICE_COINGECKO_ID: z.preprocess(value => (isBlankString(value) ? null : value), z.string().nullable().optional().default("akash-network")),
  COINGECKO_API_URL: z.string().url().default("https://api.coingecko.com/api/v3"),
  PRICE_SYNC_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(60 * 60 * 1_000),
  KEYBASE_API_URL: z.string().url().default("https://keybase.io/_/api/1.0"),
  KEYBASE_SYNC_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(6 * 60 * 60 * 1_000),
  ESCROW_CHECK_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(24 * 60 * 60 * 1_000),
  ARCHIVE_COMPACTION_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(10 * 60 * 1_000),
  NETWORK_INFO_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(10 * 60 * 1_000),
  GOV_PROPOSALS_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(10 * 60 * 1_000),
  LIVE_TALLY_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(60 * 1_000),
  /** How many of the latest committed heights validator uptime covers; the signatures of older heights are not written by a backfill and are pruned by the jobs role. */
  VALIDATOR_SIGNATURE_WINDOW_BLOCKS: z.coerce.number().int().positive().default(10_000),
  VALIDATOR_SIGNATURE_PRUNE_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(10 * 60 * 1_000),
  LEASE_MEMO_DEPLOYMENTS_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(10 * 60 * 1_000),
  GPU_PRICES_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(10 * 60 * 1_000),
  ACCOUNT_RANKS_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(10 * 60 * 1_000),
  ACTIVE_ACCOUNTS_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(10 * 60 * 1_000),
  TRANSACTION_DAYS_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(10 * 60 * 1_000),
  TOKENS_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(30 * 60 * 1_000),
  IBC_TRANSFERS_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(60 * 1_000),
  IBC_CHANNELS_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(30 * 60 * 1_000),
  EXPLORER_CHECK_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(6 * 60 * 60 * 1_000),
  /** The owner of console-api's pricing bot deployments, whose leases the gpu price index leaves out and whose bids it keeps only on the tiny pricing order. */
  PRICING_BOT_ADDRESS: z.preprocess(emptyStringAsUndefined, z.string().default("akash1pas6v0905jgyznpvnjhg7tsthuyqek60gkz7uf")),
  /** A job run past this bound is aborted and recorded as failed, so a hanging scrape cannot pin the jobs role. */
  JOB_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(5 * 60 * 1_000),
  /** The legacy indexer database (its `day.aktPrice` history) for the one-time `npm run prices:seed-legacy` import. */
  LEGACY_POSTGRES_DB_URI: z.preprocess(emptyStringAsUndefined, z.string().optional()),
  /** Public origin of the api role, advertised as the server in the OpenAPI document; unset lists no server. */
  SERVER_ORIGIN: z.preprocess(emptyStringAsUndefined, z.string().url().optional()),
  /** Server-side bound on any single query the api role runs; keep it under the caller's own timeout (console-api gives up after 10 s), or a query outlives the request that asked for it. */
  API_STATEMENT_TIMEOUT_MS: z.coerce.number().int().positive().default(9_000),
  /** The bound for the routes whose caller waits longer (provider lease revenues, gpu deployment bids); keep it under console-api's `CHAIN_INDEXER_SLOW_REQUEST_TIMEOUT_MS`. */
  API_SLOW_STATEMENT_TIMEOUT_MS: z.coerce.number().int().positive().default(29_000),
  /** The legacy Console API (its `/v1/blocks`, address transactions and dashboard endpoints) that `npm run parity` compares the api role against. */
  LEGACY_API_BASE_URL: z.preprocess(emptyStringAsUndefined, z.string().url().optional()),
  /** The api role instance `npm run parity` reads; unset skips the http check. */
  PARITY_V2_API_BASE_URL: z.preprocess(emptyStringAsUndefined, z.string().url().optional()),
  PARITY_CHECKS: commaSeparatedList.pipe(z.array(z.enum(PARITY_CHECK_NAMES))).transform(names => (names.length === 0 ? [...DEFAULT_PARITY_CHECKS] : names)),
  /** Fixed heights the active-sets and http checks compare at; a fixed height makes the comparison independent of either tip. */
  PARITY_HEIGHTS: commaSeparatedList.pipe(z.array(z.coerce.number<string>().int().positive())),
  PARITY_ADDRESSES: commaSeparatedList,
  /** Page size for the http check's list endpoints; the api role caps lists at 100. */
  PARITY_SAMPLE_LIMIT: z.coerce.number().int().min(1).max(100).default(20),
  /** Closed UTC days of dashboard graph data the http check compares; the api role serves at most a year. */
  PARITY_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  /** provider-inventory's read API that the providers check compares with the legacy Console API's provider data; unset skips the check. */
  PARITY_PROVIDER_INVENTORY_BASE_URL: z.preprocess(emptyStringAsUndefined, z.string().url().optional()),
  /** Passed to provider-inventory's network capacity so it counts the providers the legacy API's `PROVIDER_UPTIME_GRACE_PERIOD_MINUTES` does. */
  PARITY_PROVIDER_GRACE_MINUTES: z.preprocess(emptyStringAsUndefined, z.coerce.number().int().min(0).max(1_440).default(180)),
  PARITY_PROVIDER_ONLINE_MAX_DIFF: z.preprocess(emptyStringAsUndefined, z.coerce.number().int().min(0).default(3)),
  PARITY_PROVIDER_ONLINE_MAX_DIFF_RATIO: z.preprocess(emptyStringAsUndefined, z.coerce.number().min(0).max(1).default(0.05)),
  PARITY_PROVIDER_CAPACITY_TOLERANCE: z.preprocess(emptyStringAsUndefined, z.coerce.number().min(0).max(1).default(0.05)),
  PARITY_PROVIDER_NETWORK_TOLERANCE: z.preprocess(emptyStringAsUndefined, z.coerce.number().min(0).max(1).default(0.05)),
  /** Absolute difference allowed between the two sides' uptime ratios; unset skips the uptime comparison. */
  PARITY_PROVIDER_UPTIME_TOLERANCE: z.preprocess(emptyStringAsUndefined, z.coerce.number().min(0).max(1).optional()),
  /** File the parity report is written to as JSON, in addition to the log. */
  PARITY_OUTPUT: z.preprocess(emptyStringAsUndefined, z.string().optional()),
  DRIZZLE_MIGRATIONS_FOLDER: z.string().default("./drizzle"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).optional().default("info"),
  STD_OUT_LOG_FORMAT: z.enum(["json", "pretty"]).optional().default("json"),
  NODE_ENV: z.enum(["development", "production", "test"]).optional().default("development"),
  PORT: z.coerce.number().int().min(1).max(65_535).optional().default(3092)
});

export const envSchema = rawEnvSchema.superRefine((env, ctx) => {
  if (env.INDEXER_ROLE !== "backfill") {
    return;
  }

  const requiredHeights = env.BACKFILL_MODULE ? (["BACKFILL_FROM_HEIGHT"] as const) : (["BACKFILL_FROM_HEIGHT", "BACKFILL_TO_HEIGHT"] as const);
  requiredHeights.forEach(key => {
    if (env[key] === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: 'Required when INDEXER_ROLE is "backfill"' });
    }
  });

  if (env.BACKFILL_FROM_HEIGHT !== undefined && env.BACKFILL_TO_HEIGHT !== undefined && env.BACKFILL_FROM_HEIGHT > env.BACKFILL_TO_HEIGHT) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["BACKFILL_FROM_HEIGHT"], message: "BACKFILL_FROM_HEIGHT must be <= BACKFILL_TO_HEIGHT" });
  }

  if (env.BACKFILL_ARCHIVE_ONLY && !env.ARCHIVE_BUCKET) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["ARCHIVE_BUCKET"], message: "ARCHIVE_BUCKET is required when BACKFILL_ARCHIVE_ONLY is true" });
  }

  if (env.BACKFILL_ARCHIVE_ONLY && env.BACKFILL_MODULE) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["BACKFILL_MODULE"], message: "BACKFILL_MODULE cannot be combined with BACKFILL_ARCHIVE_ONLY" });
  }

  if (env.BACKFILL_RESET_MODULE && !env.BACKFILL_MODULE) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["BACKFILL_RESET_MODULE"], message: "BACKFILL_RESET_MODULE requires BACKFILL_MODULE" });
  }

  if (env.BACKFILL_RESET_MODULE && (env.BACKFILL_MODULE === "balance" || env.BACKFILL_MODULE === "staking") && !env.GENESIS_IMPORT) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["GENESIS_IMPORT"],
      message: `GENESIS_IMPORT must be true to reset the ${env.BACKFILL_MODULE} module, since the reset drops the genesis seed rows`
    });
  }
});

export type EnvConfig = z.infer<typeof envSchema>;
