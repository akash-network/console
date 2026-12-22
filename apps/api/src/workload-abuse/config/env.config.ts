import { z } from "@hono/zod-openapi";

const signaturePatternSchema = z.object({
  category: z.string().min(1),
  pattern: z.string().min(1),
  flags: z
    .string()
    .regex(/^[imsu]*$/)
    .optional()
});

const signatureGroupsSchema = z.object({
  hard: z.array(signaturePatternSchema).default([]),
  soft: z.array(signaturePatternSchema).default([]),
  proxy: z.array(signaturePatternSchema).default([])
});

export const SIGNATURE_BUCKETS = ["hard", "soft", "proxy"] as const;
export type SignatureBucket = (typeof SIGNATURE_BUCKETS)[number];
export type CompiledSignature = { bucket: SignatureBucket; category: string; pattern: RegExp };

/** The list itself lives in Doppler, so a reader of this open-source code learns how matching works but not what is matched. */
export function compileSignatures(raw: string, ctx: z.RefinementCtx): CompiledSignature[] {
  const groups = signatureGroupsSchema.safeParse(parseJson(raw));

  if (!groups.success) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `WORKLOAD_ABUSE_SIGNATURES is not a valid signature document: ${groups.error.message}` });
    return z.NEVER;
  }

  const compiled: CompiledSignature[] = [];

  for (const bucket of SIGNATURE_BUCKETS) {
    for (const { category, pattern, flags } of groups.data[bucket]) {
      try {
        compiled.push({ bucket, category, pattern: new RegExp(pattern, flags ?? "i") });
      } catch {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `WORKLOAD_ABUSE_SIGNATURES has an invalid pattern for ${bucket}/${category}` });
        return z.NEVER;
      }
    }
  }

  return compiled;
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

const DEFAULT_PROBE_INITIAL_DELAYS_MIN = "5,20,60";

/** The review is throttled per device through a pg-boss job row, which pg-boss deletes 7 days after the job finishes. */
const MAX_SIGNUP_REVIEW_WINDOW_MINUTES = 7 * 24 * 60;
const MAX_SIGNUP_REVIEW_WINDOW_HOURS = MAX_SIGNUP_REVIEW_WINDOW_MINUTES / 60;

const MAX_DELETED_TRIAL_MEMORY_DAYS = 365;
const MAX_DELETED_TRIAL_COOLDOWN_HOURS = MAX_DELETED_TRIAL_MEMORY_DAYS * 24;

const MAX_DEVICE_TRIAL_HOLD_WINDOW_DAYS = 365;

function parseMinutesList(raw: string, ctx: z.RefinementCtx): number[] {
  const entries = raw.split(",").map(entry => entry.trim());

  if (entries.some(entry => !/^\d+$/.test(entry))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "must be a comma-separated list of non-negative integers" });
    return z.NEVER;
  }

  return entries.map(Number);
}

const DEFAULT_OUTBOUND_SCAN_PORTS = "22,23,2222,3389,5900";
const MIN_OUTBOUND_SCAN_HOSTS = 3;
/** The `--netl` collector prints at most 80 lines, so no probe can show a service dialling more hosts than that. */
const MAX_OUTBOUND_SCAN_HOSTS = 80;
const MAX_PORT = 65_535;

function parsePortList(raw: string, ctx: z.RefinementCtx): number[] {
  const ports = raw.split(",").map(entry => entry.trim());

  if (ports.some(port => !/^\d+$/.test(port) || Number(port) < 1 || Number(port) > MAX_PORT)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "must be a comma-separated list of ports between 1 and 65535" });
    return z.NEVER;
  }

  return ports.map(Number);
}

function blankToUndefined(value: unknown): unknown {
  return typeof value === "string" && value.trim() === "" ? undefined : value;
}

function parseRelayEndpoints(raw: string, ctx: z.RefinementCtx): string[] {
  const parsed = z.array(z.string().min(1)).safeParse(parseJson(raw));

  if (!parsed.success) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "WORKLOAD_ABUSE_SIGNAL_RELAY_ENDPOINTS must be a JSON array of ip or ip:port strings" });
    return z.NEVER;
  }

  return parsed.data;
}

export const envSchema = z.object({
  WORKLOAD_ABUSE_PROBE_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform(value => value === "true"),
  WORKLOAD_ABUSE_SIGNATURES: z.string().default("{}").transform(compileSignatures),
  /** `detect` records hard verdicts without acting on them, so a rollout can be compared against manual review first. */
  WORKLOAD_ABUSE_ENFORCEMENT_MODE: z.enum(["detect", "enforce"]).default("detect"),
  WORKLOAD_ABUSE_PROBE_INITIAL_DELAYS_MIN: z.preprocess(blankToUndefined, z.string().default(DEFAULT_PROBE_INITIAL_DELAYS_MIN).transform(parseMinutesList)),
  WORKLOAD_ABUSE_PROBE_INTERVAL_MIN: z.coerce.number().int().positive().default(60),
  WORKLOAD_ABUSE_PROBE_JITTER_MIN: z.coerce.number().int().nonnegative().default(10),
  /** Trial deployments close after a day on their own, so this only bounds a deployment that close missed. */
  WORKLOAD_ABUSE_PROBE_MAX_PER_DEPLOYMENT: z.coerce.number().int().positive().default(30),
  WORKLOAD_ABUSE_PROBE_LOG_TAIL: z.coerce.number().int().positive().default(300),
  WORKLOAD_ABUSE_PROBE_IDLE_TIMEOUT_MS: z.coerce.number().int().positive().default(5_000),
  WORKLOAD_ABUSE_PROBE_HARD_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
  WORKLOAD_ABUSE_PROBE_MAX_OUTPUT_BYTES: z.coerce.number().int().positive().default(65_536),
  /** Long enough for a shell round trip through the proxy, short enough that a leaked token is worthless minutes later. */
  WORKLOAD_ABUSE_PROVIDER_JWT_TTL_SECONDS: z.coerce.number().int().positive().default(120),
  /** How far back the reconcile sweep looks for live trial deployments without a pending probe. */
  WORKLOAD_ABUSE_RECONCILE_MAX_AGE_HOURS: z.coerce.number().int().positive().default(26),
  /** `detect` runs every guardrail and records the verdict without writing a block or wiping a sibling. */
  WORKLOAD_ABUSE_DOMAIN_BLOCK_MODE: z.enum(["detect", "enforce"]).default("detect"),
  /** The admin console writes the table out of band, so an operator un-blocking a domain waits at most this long. */
  WORKLOAD_ABUSE_BLOCKED_DOMAIN_CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(60),
  /** Bounds the damage of a domain match that turns out to be too broad. */
  WORKLOAD_ABUSE_DOMAIN_BLOCK_MAX_SIBLINGS: z.coerce.number().int().positive().default(200),
  /** A domain with an account older than this predates the attack, so it is somebody's real domain. */
  WORKLOAD_ABUSE_DOMAIN_BLOCK_MIN_ACCOUNT_AGE_DAYS: z.coerce.number().int().positive().default(30),
  /** Keys the hashes kept of a deleted account's abuse lock, so rotating it forgets every one of them. */
  WORKLOAD_ABUSE_ACCOUNT_HASH_SECRET: z.preprocess(blankToUndefined, z.string().min(32)),
  /** Evidence rows feed the behavioural replay, so they must outlive its 30-day window with margin. */
  WORKLOAD_ABUSE_EVIDENCE_RETENTION_DAYS: z.coerce.number().int().positive().default(90),
  WORKLOAD_ABUSE_BEHAVIOURAL_SIGNALS_ENABLED: z.preprocess(
    blankToUndefined,
    z
      .enum(["true", "false"])
      .default("false")
      .transform(value => value === "true")
  ),
  WORKLOAD_ABUSE_SIGNAL_ACCEL_MIN_VRAM_MB: z.preprocess(blankToUndefined, z.coerce.number().int().positive().default(1_024)),
  WORKLOAD_ABUSE_SIGNAL_ARTIFACT_MIN_MB: z.preprocess(blankToUndefined, z.coerce.number().int().positive().default(256)),
  /** The list itself lives in Doppler: these are our own endpoints, so a reader learns how the exclusion works but not what it covers. */
  WORKLOAD_ABUSE_SIGNAL_RELAY_ENDPOINTS: z.preprocess(blankToUndefined, z.string().default("[]").transform(parseRelayEndpoints)),
  WORKLOAD_ABUSE_BEHAVIOURAL_ENFORCEMENT_ENABLED: z.preprocess(
    blankToUndefined,
    z
      .enum(["true", "false"])
      .default("false")
      .transform(value => value === "true")
  ),
  WORKLOAD_ABUSE_BEHAVIOURAL_AGREEMENT_PROBES: z.preprocess(blankToUndefined, z.coerce.number().int().positive().default(3)),
  /** Back-to-back probes can land minutes apart, so a streak also has to span real time before it counts. */
  WORKLOAD_ABUSE_BEHAVIOURAL_MIN_WINDOW_MINUTES: z.preprocess(blankToUndefined, z.coerce.number().int().positive().default(120)),
  /** `report` only logs a gpu service the shell could not open on enough probes in a row; `enforce` wipes the trial as a confirmed shape. */
  WORKLOAD_ABUSE_UNREADABLE_GPU_SERVICE_MODE: z.preprocess(blankToUndefined, z.enum(["off", "report", "enforce"]).default("report")),
  /** A provider can fail one shell session for its own reasons, so a single unreadable probe never counts. */
  WORKLOAD_ABUSE_UNREADABLE_GPU_SERVICE_MIN_PROBES: z.preprocess(blankToUndefined, z.coerce.number().int().min(2).default(2)),
  /** `report` only logs a service caught opening remote-login ports on many hosts at once; `enforce` wipes the trial on the first such probe. */
  WORKLOAD_ABUSE_OUTBOUND_SCAN_MODE: z.preprocess(blankToUndefined, z.enum(["off", "report", "enforce"]).default("report")),
  WORKLOAD_ABUSE_OUTBOUND_SCAN_PORTS: z.preprocess(blankToUndefined, z.string().default(DEFAULT_OUTBOUND_SCAN_PORTS).transform(parsePortList)),
  /** A handful of hosts is a deploy script or a git remote, so this must stay well above what one legitimate client opens at once. */
  WORKLOAD_ABUSE_OUTBOUND_SCAN_MIN_HOSTS: z.preprocess(
    blankToUndefined,
    z.coerce.number().int().min(MIN_OUTBOUND_SCAN_HOSTS).max(MAX_OUTBOUND_SCAN_HOSTS).default(10)
  ),
  /** Lives in Doppler only, and trial sign-ups go unreviewed while it is unset. */
  WORKLOAD_ABUSE_SIGNUP_REVIEW_WINDOW_MINUTES: z.preprocess(
    blankToUndefined,
    z.coerce.number().int().positive().max(MAX_SIGNUP_REVIEW_WINDOW_MINUTES).optional()
  ),
  WORKLOAD_ABUSE_SIGNUP_REVIEW_SLACK_WEBHOOK_URL: z.preprocess(blankToUndefined, z.string().url().optional()),
  /** 0 keeps no record of a deleted trial account, which is the only way to switch its refusal off. */
  WORKLOAD_ABUSE_DELETED_TRIAL_MEMORY_DAYS: z.preprocess(
    blankToUndefined,
    z.coerce.number().int().nonnegative().max(MAX_DELETED_TRIAL_MEMORY_DAYS).default(30)
  ),
  WORKLOAD_ABUSE_DELETED_TRIAL_COOLDOWN_HOURS: z.preprocess(
    blankToUndefined,
    z.coerce.number().int().positive().max(MAX_DELETED_TRIAL_COOLDOWN_HOURS).default(24)
  ),
  /** The e2e suite deletes trial accounts on its own inbox domain and signs up again from the same browser, so those deletions are not recorded. */
  WORKLOAD_ABUSE_E2E_EMAIL_DOMAIN: z.preprocess(
    blankToUndefined,
    z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/)
      .optional()
  ),
  WORKLOAD_ABUSE_DELETED_TRIAL_MAX_RETURNS: z.preprocess(blankToUndefined, z.coerce.number().int().nonnegative().default(1)),
  /** A browser fingerprint is shared by everyone behind one address with the same browser, so this switches that match off without touching the others. */
  WORKLOAD_ABUSE_DELETED_TRIAL_MATCH_FINGERPRINT: z.preprocess(
    blankToUndefined,
    z
      .enum(["true", "false"])
      .default("true")
      .transform(value => value === "true")
  ),
  /** `report` only logs the refusal a browser id would add; the id is a cookie, so clearing it escapes the match. */
  WORKLOAD_ABUSE_DELETED_TRIAL_BROWSER_MATCH_MODE: z.preprocess(blankToUndefined, z.enum(["off", "report", "enforce"]).default("report")),
  WORKLOAD_ABUSE_DAILY_SUMMARY_HOUR_UTC: z.preprocess(blankToUndefined, z.coerce.number().int().min(0).max(23).default(13)),
  /** `report` grants the trial and only logs the hold it would have placed; the hold needs the review window above to be set. */
  WORKLOAD_ABUSE_SIGNUP_HOLD_MODE: z.preprocess(blankToUndefined, z.enum(["off", "report", "enforce"]).default("report")),
  WORKLOAD_ABUSE_SIGNUP_HOLD_MIN_LINKED_ACCOUNTS: z.preprocess(blankToUndefined, z.coerce.number().int().positive().default(2)),
  /** `report` grants the trial and only logs the hold a device that already got a trial on another account would have met. */
  WORKLOAD_ABUSE_DEVICE_TRIAL_HOLD_MODE: z.preprocess(blankToUndefined, z.enum(["off", "report", "enforce"]).default("report")),
  WORKLOAD_ABUSE_DEVICE_TRIAL_HOLD_WINDOW_DAYS: z.preprocess(
    blankToUndefined,
    z.coerce.number().int().positive().max(MAX_DEVICE_TRIAL_HOLD_WINDOW_DAYS).default(30)
  ),
  /** `report` grants the trial and only logs the hold a browser refused at sign-up moments earlier would have met; `off` also stops recording refusals. */
  WORKLOAD_ABUSE_REFUSED_SIGNUP_HOLD_MODE: z.preprocess(blankToUndefined, z.enum(["off", "report", "enforce"]).default("report")),
  WORKLOAD_ABUSE_REFUSED_SIGNUP_HOLD_WINDOW_MINUTES: z.preprocess(
    blankToUndefined,
    z.coerce.number().int().positive().max(MAX_SIGNUP_REVIEW_WINDOW_MINUTES).default(60)
  ),
  /** `report` grants the trial and only logs; unlike the device hold, `enforce` holds without a review window or fingerprint. */
  WORKLOAD_ABUSE_GENERATED_EMAIL_TAG_HOLD_MODE: z.preprocess(blankToUndefined, z.enum(["off", "report", "enforce"]).default("report")),
  /** `report` grants the trial and only logs the email domain signals that would have held it. */
  WORKLOAD_ABUSE_EMAIL_DOMAIN_HOLD_MODE: z.preprocess(blankToUndefined, z.enum(["off", "report", "enforce"]).default("report")),
  /** `report` logs the block a held sign-up would have placed on its domain; only a hold tied to an already blocked domain blocks. */
  WORKLOAD_ABUSE_HELD_SIGNUP_DOMAIN_BLOCK_MODE: z.preprocess(blankToUndefined, z.enum(["off", "report", "enforce"]).default("report")),
  /** `report` grants the trial and only logs a sign-up whose third-party mail provider mostly serves blocked domains. */
  WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_HOLD_MODE: z.preprocess(blankToUndefined, z.enum(["off", "report", "enforce"]).default("report")),
  /** Share of the other profiled domains on a mail provider that must be blocked, so a mainstream host missing from the exclusion list cannot link its customers. */
  WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_MIN_BLOCKED_SHARE: z.preprocess(blankToUndefined, z.coerce.number().gt(0).max(1).default(0.5)),
  /** A single blocked domain pointed at a small honest provider must not be enough to hold that provider's customers. */
  WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_MIN_BLOCKED_DOMAINS: z.preprocess(blankToUndefined, z.coerce.number().int().positive().default(2)),
  WORKLOAD_ABUSE_EMAIL_DOMAIN_BURST_MIN_SIGNUPS: z.preprocess(blankToUndefined, z.coerce.number().int().positive().default(5)),
  WORKLOAD_ABUSE_EMAIL_DOMAIN_BURST_WINDOW_HOURS: z.preprocess(blankToUndefined, z.coerce.number().int().positive().default(24)),
  /** `report` grants the trial and only logs the hold a further sign-up from a new email domain would have met. */
  WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_HOLD_MODE: z.preprocess(blankToUndefined, z.enum(["off", "report", "enforce"]).default("report")),
  /** Counts the sign-up being assessed, so 2 holds every sign-up after a domain's first inside the window. */
  WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_MIN_SIGNUPS: z.preprocess(blankToUndefined, z.coerce.number().int().min(2).default(2)),
  WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_WINDOW_HOURS: z.preprocess(
    blankToUndefined,
    z.coerce.number().int().positive().max(MAX_SIGNUP_REVIEW_WINDOW_HOURS).default(24)
  ),
  /** `report` logs the block a staff termination would have placed on the account's email domain, under the same guardrails as every automatic block. */
  WORKLOAD_ABUSE_TERMINATED_ACCOUNT_DOMAIN_BLOCK_MODE: z.preprocess(blankToUndefined, z.enum(["off", "report", "enforce"]).default("report"))
});

export type WorkloadAbuseConfig = z.infer<typeof envSchema>;
