import { describe, expect, it } from "bun:test";

import { envSchema } from "./env.config";

describe("deployment envSchema", () => {
  describe("DEPLOYMENT_DEFAULT_DEPOSIT", () => {
    it("defaults to 0.5 when omitted", () => {
      expect(envSchema.parse(setup()).DEPLOYMENT_DEFAULT_DEPOSIT).toBe(0.5);
    });

    it("accepts a positive value", () => {
      expect(envSchema.parse(setup({ DEPLOYMENT_DEFAULT_DEPOSIT: "1.25" })).DEPLOYMENT_DEFAULT_DEPOSIT).toBe(1.25);
    });

    it("rejects a zero value", () => {
      expect(() => envSchema.parse(setup({ DEPLOYMENT_DEFAULT_DEPOSIT: "0" }))).toThrow();
    });

    it("rejects a negative value", () => {
      expect(() => envSchema.parse(setup({ DEPLOYMENT_DEFAULT_DEPOSIT: "-1" }))).toThrow();
    });

    it("rejects a value that rounds to zero on-chain", () => {
      expect(() => envSchema.parse(setup({ DEPLOYMENT_DEFAULT_DEPOSIT: "0.0000001" }))).toThrow();
    });

    it("rejects a non-finite value", () => {
      expect(() => envSchema.parse(setup({ DEPLOYMENT_DEFAULT_DEPOSIT: "Infinity" }))).toThrow();
    });

    it("rejects a non-numeric value", () => {
      expect(() => envSchema.parse(setup({ DEPLOYMENT_DEFAULT_DEPOSIT: "abc" }))).toThrow();
    });
  });

  describe("SDL_SECRETS_MAX_COUNT and SDL_SECRETS_MAX_VALUE_BYTES", () => {
    it("accepts the limits the create route's body limit was sized for", () => {
      const result = envSchema.safeParse(setup());

      expect(result.success).toBe(true);
      expect(result.success && result.data.SDL_SECRETS_MAX_COUNT).toBe(100);
      expect(result.success && result.data.SDL_SECRETS_MAX_VALUE_BYTES).toBe(16 * 1024);
    });

    it("accepts limits below what the body limit was sized for", () => {
      expect(envSchema.safeParse(setup({ SDL_SECRETS_MAX_COUNT: 10, SDL_SECRETS_MAX_VALUE_BYTES: 1024 })).success).toBe(true);
    });

    it("rejects a count the body limit could not carry, naming both limits that produced it", () => {
      const result = envSchema.safeParse(setup({ SDL_SECRETS_MAX_COUNT: 101 }));

      expect(result.success).toBe(false);
      expect(!result.success && result.error.issues.map(issue => issue.path)).toEqual([["SDL_SECRETS_MAX_COUNT"], ["SDL_SECRETS_MAX_VALUE_BYTES"]]);
    });

    it("rejects a value size the body limit could not carry, naming the offending limit too", () => {
      const result = envSchema.safeParse(setup({ SDL_SECRETS_MAX_VALUE_BYTES: 16 * 1024 + 1 }));

      expect(result.success).toBe(false);
      expect(!result.success && result.error.issues.map(issue => issue.path)).toContainEqual(["SDL_SECRETS_MAX_VALUE_BYTES"]);
    });

    it("lets a raised value size be paid for by a lowered count", () => {
      expect(envSchema.safeParse(setup({ SDL_SECRETS_MAX_COUNT: 50, SDL_SECRETS_MAX_VALUE_BYTES: 32 * 1024 })).success).toBe(true);
    });

    it("rejects a zero count", () => {
      expect(envSchema.safeParse(setup({ SDL_SECRETS_MAX_COUNT: 0 })).success).toBe(false);
    });

    it("rejects a fractional value size", () => {
      expect(envSchema.safeParse(setup({ SDL_SECRETS_MAX_VALUE_BYTES: 1024.5 })).success).toBe(false);
    });
  });

  describe("AUTO_TOP_UP_TARGET_RUNWAY_IN_H", () => {
    it("accepts the default target runway and look-ahead window", () => {
      const result = envSchema.safeParse(setup());

      expect(result.success).toBe(true);
      expect(result.success && result.data.AUTO_TOP_UP_TARGET_RUNWAY_IN_H).toBe(48);
      expect(result.success && result.data.AUTO_TOP_UP_LOOK_AHEAD_WINDOW_IN_H).toBe(24);
    });

    it("rejects a target runway equal to the look-ahead window", () => {
      const result = envSchema.safeParse(setup({ AUTO_TOP_UP_TARGET_RUNWAY_IN_H: 24, AUTO_TOP_UP_LOOK_AHEAD_WINDOW_IN_H: 24 }));

      expect(result.success).toBe(false);
      expect(!result.success && result.error.issues[0].path).toEqual(["AUTO_TOP_UP_TARGET_RUNWAY_IN_H"]);
    });

    it("rejects a target runway below the look-ahead window", () => {
      const result = envSchema.safeParse(setup({ AUTO_TOP_UP_TARGET_RUNWAY_IN_H: 12, AUTO_TOP_UP_LOOK_AHEAD_WINDOW_IN_H: 24 }));

      expect(result.success).toBe(false);
      expect(!result.success && result.error.issues[0].path).toEqual(["AUTO_TOP_UP_TARGET_RUNWAY_IN_H"]);
    });

    it("rejects a negative target runway even when it stays above the look-ahead window", () => {
      const result = envSchema.safeParse(setup({ AUTO_TOP_UP_TARGET_RUNWAY_IN_H: -1, AUTO_TOP_UP_LOOK_AHEAD_WINDOW_IN_H: -2 }));

      expect(result.success).toBe(false);
      expect(!result.success && result.error.issues.some(issue => issue.path[0] === "AUTO_TOP_UP_TARGET_RUNWAY_IN_H")).toBe(true);
    });

    it("rejects a negative look-ahead window", () => {
      const result = envSchema.safeParse(setup({ AUTO_TOP_UP_LOOK_AHEAD_WINDOW_IN_H: -24 }));

      expect(result.success).toBe(false);
      expect(!result.success && result.error.issues.some(issue => issue.path[0] === "AUTO_TOP_UP_LOOK_AHEAD_WINDOW_IN_H")).toBe(true);
    });

    it("accepts a zero look-ahead window", () => {
      const result = envSchema.safeParse(setup({ AUTO_TOP_UP_LOOK_AHEAD_WINDOW_IN_H: 0 }));

      expect(result.success).toBe(true);
    });

    it("rejects an infinite target runway", () => {
      const result = envSchema.safeParse(setup({ AUTO_TOP_UP_TARGET_RUNWAY_IN_H: "Infinity" }));

      expect(result.success).toBe(false);
      expect(!result.success && result.error.issues.some(issue => issue.path[0] === "AUTO_TOP_UP_TARGET_RUNWAY_IN_H")).toBe(true);
    });

    it("rejects an infinite look-ahead window", () => {
      const result = envSchema.safeParse(setup({ AUTO_TOP_UP_LOOK_AHEAD_WINDOW_IN_H: Infinity }));

      expect(result.success).toBe(false);
      expect(!result.success && result.error.issues.some(issue => issue.path[0] === "AUTO_TOP_UP_LOOK_AHEAD_WINDOW_IN_H")).toBe(true);
    });

    it("accepts a target runway above the look-ahead window", () => {
      const result = envSchema.safeParse(setup({ AUTO_TOP_UP_TARGET_RUNWAY_IN_H: 36, AUTO_TOP_UP_LOOK_AHEAD_WINDOW_IN_H: 12 }));

      expect(result.success).toBe(true);
    });
  });

  describe("AUTO_TOP_UP_INITIAL_RUNWAY_IN_H", () => {
    it("defaults to 4 hours", () => {
      expect(envSchema.parse(setup()).AUTO_TOP_UP_INITIAL_RUNWAY_IN_H).toBe(4);
    });

    it("accepts an initial runway equal to the target runway", () => {
      expect(envSchema.parse(setup({ AUTO_TOP_UP_INITIAL_RUNWAY_IN_H: "48", AUTO_TOP_UP_TARGET_RUNWAY_IN_H: "48" })).AUTO_TOP_UP_INITIAL_RUNWAY_IN_H).toBe(48);
    });

    it("rejects an initial runway above the target runway", () => {
      expectRejected(setup({ AUTO_TOP_UP_INITIAL_RUNWAY_IN_H: "49", AUTO_TOP_UP_TARGET_RUNWAY_IN_H: "48" }), "AUTO_TOP_UP_INITIAL_RUNWAY_IN_H");
    });

    it("accepts an initial runway that outlasts the funding cooldown", () => {
      expect(envSchema.parse(setup({ AUTO_TOP_UP_INITIAL_RUNWAY_IN_H: "1.5", AUTO_TOP_UP_DEDUP_COOLDOWN_IN_MIN: "60" })).AUTO_TOP_UP_INITIAL_RUNWAY_IN_H).toBe(
        1.5
      );
    });

    it("rejects an initial runway that runs out by the end of the funding cooldown", () => {
      expectRejected(setup({ AUTO_TOP_UP_INITIAL_RUNWAY_IN_H: "1", AUTO_TOP_UP_DEDUP_COOLDOWN_IN_MIN: "60" }), "AUTO_TOP_UP_INITIAL_RUNWAY_IN_H");
    });

    it("rejects an infinite initial runway", () => {
      expectRejected(setup({ AUTO_TOP_UP_INITIAL_RUNWAY_IN_H: "Infinity" }), "AUTO_TOP_UP_INITIAL_RUNWAY_IN_H");
    });
  });

  describe("RUNTIME_LIMIT_WARNING_MIN_LIMIT_IN_H", () => {
    it("defaults to a lead of 6h and a minimum limit of 12h", () => {
      const result = envSchema.safeParse(setup());

      expect(result.success).toBe(true);
      expect(result.success && result.data.RUNTIME_LIMIT_WARNING_LEAD_IN_H).toBe(6);
      expect(result.success && result.data.RUNTIME_LIMIT_WARNING_MIN_LIMIT_IN_H).toBe(12);
    });

    it("accepts a minimum limit of exactly twice the lead", () => {
      const result = envSchema.safeParse(setup({ RUNTIME_LIMIT_WARNING_LEAD_IN_H: 4, RUNTIME_LIMIT_WARNING_MIN_LIMIT_IN_H: 8 }));

      expect(result.success).toBe(true);
    });

    it("rejects a minimum limit below twice the lead", () => {
      const result = envSchema.safeParse(setup({ RUNTIME_LIMIT_WARNING_LEAD_IN_H: 6, RUNTIME_LIMIT_WARNING_MIN_LIMIT_IN_H: 8 }));

      expect(result.success).toBe(false);
      expect(!result.success && result.error.issues[0].path).toEqual(["RUNTIME_LIMIT_WARNING_MIN_LIMIT_IN_H"]);
    });

    it("rejects a zero lead", () => {
      const result = envSchema.safeParse(setup({ RUNTIME_LIMIT_WARNING_LEAD_IN_H: 0 }));

      expect(result.success).toBe(false);
      expect(!result.success && result.error.issues.some(issue => issue.path[0] === "RUNTIME_LIMIT_WARNING_LEAD_IN_H")).toBe(true);
    });

    it("rejects an infinite lead", () => {
      const result = envSchema.safeParse(setup({ RUNTIME_LIMIT_WARNING_LEAD_IN_H: "Infinity" }));

      expect(result.success).toBe(false);
      expect(!result.success && result.error.issues.some(issue => issue.path[0] === "RUNTIME_LIMIT_WARNING_LEAD_IN_H")).toBe(true);
    });
  });

  describe("PROVIDER_UNREACHABLE_NOTIFY_AFTER_DAYS", () => {
    it("defaults to warning after 3 dark days and trusting outages re-checked within 3 hours", () => {
      const result = envSchema.safeParse(setup());

      expect(result.success).toBe(true);
      expect(result.success && result.data.PROVIDER_UNREACHABLE_NOTIFY_AFTER_DAYS).toBe(3);
      expect(result.success && result.data.PROVIDER_OUTAGE_FRESHNESS_WINDOW_IN_H).toBe(3);
    });

    it("rejects warning after zero days, which would report every blip", () => {
      const result = envSchema.safeParse(setup({ PROVIDER_UNREACHABLE_NOTIFY_AFTER_DAYS: 0 }));

      expect(result.success).toBe(false);
      expect(!result.success && result.error.issues.some(issue => issue.path[0] === "PROVIDER_UNREACHABLE_NOTIFY_AFTER_DAYS")).toBe(true);
    });

    it("defaults to closing after 14 dark days", () => {
      const result = envSchema.safeParse(setup());

      expect(result.success).toBe(true);
      expect(result.success && result.data.PROVIDER_UNREACHABLE_CLOSE_AFTER_DAYS).toBe(14);
    });

    it("rejects closing on the same day the owner is warned", () => {
      const result = envSchema.safeParse(setup({ PROVIDER_UNREACHABLE_NOTIFY_AFTER_DAYS: 5, PROVIDER_UNREACHABLE_CLOSE_AFTER_DAYS: 5 }));

      expect(result.success).toBe(false);
      expect(!result.success && result.error.issues[0].path).toEqual(["PROVIDER_UNREACHABLE_CLOSE_AFTER_DAYS"]);
    });

    it("rejects closing before the owner has been warned", () => {
      const result = envSchema.safeParse(setup({ PROVIDER_UNREACHABLE_NOTIFY_AFTER_DAYS: 5, PROVIDER_UNREACHABLE_CLOSE_AFTER_DAYS: 4 }));

      expect(result.success).toBe(false);
      expect(!result.success && result.error.issues[0].path).toEqual(["PROVIDER_UNREACHABLE_CLOSE_AFTER_DAYS"]);
    });

    it("rejects an unbounded freshness window, which would trust an outage record nobody maintains", () => {
      const result = envSchema.safeParse(setup({ PROVIDER_OUTAGE_FRESHNESS_WINDOW_IN_H: Infinity }));

      expect(result.success).toBe(false);
      expect(!result.success && result.error.issues.some(issue => issue.path[0] === "PROVIDER_OUTAGE_FRESHNESS_WINDOW_IN_H")).toBe(true);
    });

    it("requires somewhere to read the outage record from", () => {
      const config = setup();
      delete (config as Record<string, unknown>).PROVIDER_INVENTORY_API_URL;

      const result = envSchema.safeParse(config);

      expect(result.success).toBe(false);
      expect(!result.success && result.error.issues.some(issue => issue.path[0] === "PROVIDER_INVENTORY_API_URL")).toBe(true);
    });
  });

  describe("AUTO_TOP_UP_BALANCE_HEADROOM_IN_USD", () => {
    it("defaults to 5 when omitted", () => {
      const result = envSchema.safeParse(setup());

      expect(result.success).toBe(true);
      expect(result.success && result.data.AUTO_TOP_UP_BALANCE_HEADROOM_IN_USD).toBe(5);
    });

    it("accepts a zero headroom", () => {
      const result = envSchema.safeParse(setup({ AUTO_TOP_UP_BALANCE_HEADROOM_IN_USD: 0 }));

      expect(result.success).toBe(true);
    });

    it("rejects a negative headroom", () => {
      const result = envSchema.safeParse(setup({ AUTO_TOP_UP_BALANCE_HEADROOM_IN_USD: -5 }));

      expect(result.success).toBe(false);
      expect(!result.success && result.error.issues.some(issue => issue.path[0] === "AUTO_TOP_UP_BALANCE_HEADROOM_IN_USD")).toBe(true);
    });

    it("rejects an infinite headroom, which would waive the floor and spend the whole balance", () => {
      const result = envSchema.safeParse(setup({ AUTO_TOP_UP_BALANCE_HEADROOM_IN_USD: Infinity }));

      expect(result.success).toBe(false);
      expect(!result.success && result.error.issues.some(issue => issue.path[0] === "AUTO_TOP_UP_BALANCE_HEADROOM_IN_USD")).toBe(true);
    });

    it("rejects a headroom coerced from an infinite string", () => {
      const result = envSchema.safeParse(setup({ AUTO_TOP_UP_BALANCE_HEADROOM_IN_USD: "Infinity" }));

      expect(result.success).toBe(false);
      expect(!result.success && result.error.issues.some(issue => issue.path[0] === "AUTO_TOP_UP_BALANCE_HEADROOM_IN_USD")).toBe(true);
    });
  });

  describe("UNBACKED_DEPLOYMENT_SETTING_GRACE_IN_MIN", () => {
    it("defaults to an hour when omitted", () => {
      expect(envSchema.parse(setup()).UNBACKED_DEPLOYMENT_SETTING_GRACE_IN_MIN).toBe(60);
    });

    it("accepts a longer grace, which only ever delays a deletion", () => {
      expect(envSchema.parse(setup({ UNBACKED_DEPLOYMENT_SETTING_GRACE_IN_MIN: "720" })).UNBACKED_DEPLOYMENT_SETTING_GRACE_IN_MIN).toBe(720);
    });

    it("accepts the shortest grace on the floor", () => {
      expect(envSchema.parse(setup({ UNBACKED_DEPLOYMENT_SETTING_GRACE_IN_MIN: 15 })).UNBACKED_DEPLOYMENT_SETTING_GRACE_IN_MIN).toBe(15);
    });

    it("rejects a grace below the floor, which would delete creates still in flight", () => {
      expectRejected(setup({ UNBACKED_DEPLOYMENT_SETTING_GRACE_IN_MIN: 14 }), "UNBACKED_DEPLOYMENT_SETTING_GRACE_IN_MIN");
    });

    it("rejects a fraction of a minute coerced from a string", () => {
      expectRejected(setup({ UNBACKED_DEPLOYMENT_SETTING_GRACE_IN_MIN: "0.01" }), "UNBACKED_DEPLOYMENT_SETTING_GRACE_IN_MIN");
    });

    it("rejects a zero grace", () => {
      expectRejected(setup({ UNBACKED_DEPLOYMENT_SETTING_GRACE_IN_MIN: 0 }), "UNBACKED_DEPLOYMENT_SETTING_GRACE_IN_MIN");
    });

    it("rejects a negative grace", () => {
      expectRejected(setup({ UNBACKED_DEPLOYMENT_SETTING_GRACE_IN_MIN: -60 }), "UNBACKED_DEPLOYMENT_SETTING_GRACE_IN_MIN");
    });

    it("rejects an infinite grace", () => {
      expectRejected(setup({ UNBACKED_DEPLOYMENT_SETTING_GRACE_IN_MIN: "Infinity" }), "UNBACKED_DEPLOYMENT_SETTING_GRACE_IN_MIN");
    });

    it("rejects a non-numeric grace", () => {
      expectRejected(setup({ UNBACKED_DEPLOYMENT_SETTING_GRACE_IN_MIN: "soon" }), "UNBACKED_DEPLOYMENT_SETTING_GRACE_IN_MIN");
    });
  });

  describe("UNBACKED_DEPLOYMENT_SETTING_RETRY_LIMIT", () => {
    it("defaults to 47 retries, a horizon of 48 attempts, when omitted", () => {
      expect(envSchema.parse(setup()).UNBACKED_DEPLOYMENT_SETTING_RETRY_LIMIT).toBe(47);
    });

    it("accepts a single retry", () => {
      expect(envSchema.parse(setup({ UNBACKED_DEPLOYMENT_SETTING_RETRY_LIMIT: "1" })).UNBACKED_DEPLOYMENT_SETTING_RETRY_LIMIT).toBe(1);
    });

    it("rejects no retries at all, which would leak on the first chain hiccup", () => {
      expectRejected(setup({ UNBACKED_DEPLOYMENT_SETTING_RETRY_LIMIT: 0 }), "UNBACKED_DEPLOYMENT_SETTING_RETRY_LIMIT");
    });

    it("rejects a fractional retry count", () => {
      expectRejected(setup({ UNBACKED_DEPLOYMENT_SETTING_RETRY_LIMIT: 2.5 }), "UNBACKED_DEPLOYMENT_SETTING_RETRY_LIMIT");
    });

    it("rejects a negative retry count", () => {
      expectRejected(setup({ UNBACKED_DEPLOYMENT_SETTING_RETRY_LIMIT: -1 }), "UNBACKED_DEPLOYMENT_SETTING_RETRY_LIMIT");
    });

    it("rejects a non-numeric retry count", () => {
      expectRejected(setup({ UNBACKED_DEPLOYMENT_SETTING_RETRY_LIMIT: "many" }), "UNBACKED_DEPLOYMENT_SETTING_RETRY_LIMIT");
    });
  });

  describe("UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_IN_SEC", () => {
    it("defaults to half a minute when omitted", () => {
      expect(envSchema.parse(setup()).UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_IN_SEC).toBe(30);
    });

    it("accepts a one second first gap", () => {
      expect(envSchema.parse(setup({ UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_IN_SEC: "1" })).UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_IN_SEC).toBe(1);
    });

    it("rejects a zero first gap, which collapses the whole backoff to nothing", () => {
      expectRejected(setup({ UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_IN_SEC: 0 }), "UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_IN_SEC");
    });

    it("rejects a fractional first gap, which pg-boss stores as whole seconds", () => {
      expectRejected(setup({ UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_IN_SEC: 0.5 }), "UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_IN_SEC");
    });

    it("rejects a negative first gap", () => {
      expectRejected(setup({ UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_IN_SEC: -30 }), "UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_IN_SEC");
    });

    it("rejects a non-numeric first gap", () => {
      expectRejected(setup({ UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_IN_SEC: "soon" }), "UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_IN_SEC");
    });
  });

  describe("UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_MAX_IN_MIN", () => {
    it("defaults to half an hour when omitted", () => {
      expect(envSchema.parse(setup()).UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_MAX_IN_MIN).toBe(30);
    });

    it("accepts a tighter ceiling", () => {
      expect(envSchema.parse(setup({ UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_MAX_IN_MIN: "5" })).UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_MAX_IN_MIN).toBe(5);
    });

    it("rejects a zero ceiling, which would cap every gap at nothing", () => {
      expectRejected(setup({ UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_MAX_IN_MIN: 0 }), "UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_MAX_IN_MIN");
    });

    it("rejects a negative ceiling", () => {
      expectRejected(setup({ UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_MAX_IN_MIN: -30 }), "UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_MAX_IN_MIN");
    });

    it("rejects an infinite ceiling", () => {
      expectRejected(setup({ UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_MAX_IN_MIN: "Infinity" }), "UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_MAX_IN_MIN");
    });

    it("rejects a non-numeric ceiling", () => {
      expectRejected(setup({ UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_MAX_IN_MIN: "long" }), "UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_MAX_IN_MIN");
    });

    it("accepts half a minute, which is a whole number of seconds", () => {
      expect(envSchema.parse(setup({ UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_MAX_IN_MIN: 0.5 })).UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_MAX_IN_MIN).toBe(0.5);
    });

    it("accepts a quarter of a minute, which is a whole number of seconds", () => {
      expect(envSchema.parse(setup({ UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_MAX_IN_MIN: "0.25" })).UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_MAX_IN_MIN).toBe(
        0.25
      );
    });

    it("rejects a ceiling that converts to a fraction of a second, which the integer column would refuse", () => {
      expectRejected(setup({ UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_MAX_IN_MIN: 1.01 }), "UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_MAX_IN_MIN");
    });

    it("rejects a fractional ceiling coerced from a string", () => {
      expectRejected(setup({ UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_MAX_IN_MIN: "1.01" }), "UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_MAX_IN_MIN");
    });
  });

  describe("LEASE_GPU_DETECTION_ENABLED", () => {
    it("is off unless an environment asks for it", () => {
      expect(envSchema.parse(setup()).LEASE_GPU_DETECTION_ENABLED).toBe("false");
    });

    it("accepts being turned on", () => {
      expect(envSchema.parse(setup({ LEASE_GPU_DETECTION_ENABLED: "true" })).LEASE_GPU_DETECTION_ENABLED).toBe("true");
    });

    it("rejects anything that is neither", () => {
      expect(() => envSchema.parse(setup({ LEASE_GPU_DETECTION_ENABLED: "yes" }))).toThrow();
    });

    it("stays off when the variable is set but blank", () => {
      expect(envSchema.parse(setup({ LEASE_GPU_DETECTION_ENABLED: "" })).LEASE_GPU_DETECTION_ENABLED).toBe("false");
    });
  });

  describe("LEASE_GPU_DETECTION_DELAYS_MIN", () => {
    it("defaults to a ladder sized for a slow image pull", () => {
      expect(envSchema.parse(setup()).LEASE_GPU_DETECTION_DELAYS_MIN).toEqual([3, 15, 60]);
    });

    it("falls back to that ladder when the variable is set but blank", () => {
      expect(envSchema.parse(setup({ LEASE_GPU_DETECTION_DELAYS_MIN: "" })).LEASE_GPU_DETECTION_DELAYS_MIN).toEqual([3, 15, 60]);
    });

    it("reads a list of its own", () => {
      expect(envSchema.parse(setup({ LEASE_GPU_DETECTION_DELAYS_MIN: "1, 2,5" })).LEASE_GPU_DETECTION_DELAYS_MIN).toEqual([1, 2, 5]);
    });

    it("rejects a list carrying something that is not a whole number of minutes", () => {
      expectRejected(setup({ LEASE_GPU_DETECTION_DELAYS_MIN: "3,later" }), "LEASE_GPU_DETECTION_DELAYS_MIN");
      expectRejected(setup({ LEASE_GPU_DETECTION_DELAYS_MIN: "3,-1" }), "LEASE_GPU_DETECTION_DELAYS_MIN");
    });
  });

  describe("the bounds one probe run is held to", () => {
    it.each([
      ["LEASE_GPU_DETECTION_MAX_LEASES_PER_DEPLOYMENT", 4],
      ["LEASE_GPU_DETECTION_MAX_SERVICES_PER_LEASE", 4],
      ["LEASE_GPU_DETECTION_MAX_REPLICAS_PER_SERVICE", 4],
      ["LEASE_GPU_DETECTION_IDLE_TIMEOUT_MS", 3_000],
      ["LEASE_GPU_DETECTION_HARD_TIMEOUT_MS", 10_000],
      ["LEASE_GPU_DETECTION_MAX_OUTPUT_BYTES", 8_192],
      ["LEASE_GPU_DETECTION_PROVIDER_JWT_TTL_SECONDS", 120],
      ["LEASE_GPU_DETECTION_RECONCILE_MAX_AGE_HOURS", 720],
      ["LEASE_GPU_DETECTION_RECONCILE_BACKOFF_HOURS", 24]
    ])("defaults %s to %i when it is unset or blank", (key, expected) => {
      expect(envSchema.parse(setup())[key as "LEASE_GPU_DETECTION_MAX_SERVICES_PER_LEASE"]).toBe(expected);
      expect(envSchema.parse(setup({ [key]: "" }))[key as "LEASE_GPU_DETECTION_MAX_SERVICES_PER_LEASE"]).toBe(expected);
    });

    it.each([
      "LEASE_GPU_DETECTION_MAX_LEASES_PER_DEPLOYMENT",
      "LEASE_GPU_DETECTION_MAX_SERVICES_PER_LEASE",
      "LEASE_GPU_DETECTION_MAX_REPLICAS_PER_SERVICE",
      "LEASE_GPU_DETECTION_IDLE_TIMEOUT_MS",
      "LEASE_GPU_DETECTION_HARD_TIMEOUT_MS",
      "LEASE_GPU_DETECTION_MAX_OUTPUT_BYTES",
      "LEASE_GPU_DETECTION_PROVIDER_JWT_TTL_SECONDS",
      "LEASE_GPU_DETECTION_RECONCILE_MAX_AGE_HOURS",
      "LEASE_GPU_DETECTION_RECONCILE_BACKOFF_HOURS"
    ])("rejects a %s that would probe nothing", key => {
      expectRejected(setup({ [key]: "0" }), key);
    });
  });

  describe("LEASE_GPU_DETECTION_RECONCILE_BACKOFF_HOURS", () => {
    it("accepts a backoff just inside the week pg-boss keeps a finished job", () => {
      expect(envSchema.parse(setup({ LEASE_GPU_DETECTION_RECONCILE_BACKOFF_HOURS: "167" })).LEASE_GPU_DETECTION_RECONCILE_BACKOFF_HOURS).toBe(167);
    });

    it("rejects a backoff that would outlive the finished jobs it reads", () => {
      expectRejected(setup({ LEASE_GPU_DETECTION_RECONCILE_BACKOFF_HOURS: "168" }), "LEASE_GPU_DETECTION_RECONCILE_BACKOFF_HOURS");
    });
  });

  describe("GCP_KMS_AUTH", () => {
    const serviceAccountKey = { project_id: "console-prod", client_email: "kms@console-prod.iam.gserviceaccount.com", private_key: "private-key" };

    it("accepts a service account key file, which carries no servicePath", () => {
      expect(envSchema.parse(setup({ GCP_KMS_AUTH: JSON.stringify(serviceAccountKey) })).GCP_KMS_AUTH).toEqual(serviceAccountKey);
    });

    it("accepts emulator credentials pointing at a servicePath", () => {
      const emulatorAuth = { project_id: "console-test", servicePath: "http://localhost:8085" };

      expect(envSchema.parse(setup({ GCP_KMS_AUTH: JSON.stringify(emulatorAuth) })).GCP_KMS_AUTH).toEqual(emulatorAuth);
    });

    it("rejects a service account key without a private key", () => {
      const { private_key: _, ...withoutPrivateKey } = serviceAccountKey;

      expectRejected(setup({ GCP_KMS_AUTH: JSON.stringify(withoutPrivateKey) }), "GCP_KMS_AUTH");
    });

    it("rejects a servicePath that is not a URL", () => {
      expectRejected(setup({ GCP_KMS_AUTH: JSON.stringify({ ...serviceAccountKey, servicePath: "localhost" }) }), "GCP_KMS_AUTH");
    });

    it("rejects a value that is not JSON", () => {
      expectRejected(setup({ GCP_KMS_AUTH: "not-json" }), "GCP_KMS_AUTH");
    });
  });

  function expectRejected(env: Record<string, unknown>, key: string) {
    const result = envSchema.safeParse(env);

    expect(result.success).toBe(false);
    expect(!result.success && result.error.issues.some(issue => issue.path[0] === key)).toBe(true);
  }

  function setup(overrides: Record<string, unknown> = {}) {
    return {
      PROVIDER_PROXY_URL: "https://provider-proxy.example.com",
      PROVIDER_INVENTORY_API_URL: "https://provider-inventory.example.com",
      DEPLOY_WEB_BASE_URL: "https://console.example.com",
      GCP_KMS_AUTH: JSON.stringify({ project_id: "console-test", servicePath: "http://localhost:8085" }),
      ...overrides
    };
  }
});
