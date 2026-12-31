import { describe, expect, it } from "vitest";

import { envSchema } from "./env.config";

describe("workload abuse env config", () => {
  it("defaults to probing disabled with no signatures", () => {
    const config = setup();

    expect(config.WORKLOAD_ABUSE_PROBE_ENABLED).toBe(false);
    expect(config.WORKLOAD_ABUSE_SIGNATURES).toEqual([]);
    expect(config.WORKLOAD_ABUSE_PROBE_INITIAL_DELAYS_MIN).toEqual([5, 20, 60]);
  });

  it("compiles the signature document into case-insensitive regexes tagged with their bucket", () => {
    const config = setup({
      WORKLOAD_ABUSE_PROBE_ENABLED: "true",
      WORKLOAD_ABUSE_SIGNATURES: JSON.stringify({
        hard: [{ category: "stratum-url", pattern: "stratum\\+tcp://" }],
        soft: [{ category: "pool-port", pattern: ":3333\\b", flags: "" }]
      })
    });

    expect(config.WORKLOAD_ABUSE_PROBE_ENABLED).toBe(true);
    expect(config.WORKLOAD_ABUSE_SIGNATURES).toEqual([
      { bucket: "hard", category: "stratum-url", pattern: /stratum\+tcp:\/\//i },
      { bucket: "soft", category: "pool-port", pattern: /:3333\b/ }
    ]);
  });

  it("defaults behavioural signals to off with no relay endpoints", () => {
    const config = setup();

    expect(config.WORKLOAD_ABUSE_BEHAVIOURAL_SIGNALS_ENABLED).toBe(false);
    expect(config.WORKLOAD_ABUSE_SIGNAL_RELAY_ENDPOINTS).toEqual([]);
    expect(config.WORKLOAD_ABUSE_SIGNAL_ACCEL_MIN_VRAM_MB).toBe(1024);
    expect(config.WORKLOAD_ABUSE_SIGNAL_ARTIFACT_MIN_MB).toBe(256);
  });

  it("defaults behavioural enforcement to off behind a multi-probe agreement", () => {
    const config = setup();

    expect(config.WORKLOAD_ABUSE_BEHAVIOURAL_ENFORCEMENT_ENABLED).toBe(false);
    expect(config.WORKLOAD_ABUSE_BEHAVIOURAL_AGREEMENT_PROBES).toBe(3);
    expect(config.WORKLOAD_ABUSE_BEHAVIOURAL_MIN_WINDOW_MINUTES).toBe(120);
  });

  it("parses the relay endpoint list", () => {
    const config = setup({ WORKLOAD_ABUSE_SIGNAL_RELAY_ENDPOINTS: JSON.stringify(["10.0.0.7", "10.0.0.8:443"]) });

    expect(config.WORKLOAD_ABUSE_SIGNAL_RELAY_ENDPOINTS).toEqual(["10.0.0.7", "10.0.0.8:443"]);
  });

  it("falls back to no relay endpoints when the variable is set but blank", () => {
    const config = setup({ WORKLOAD_ABUSE_SIGNAL_RELAY_ENDPOINTS: "  " });

    expect(config.WORKLOAD_ABUSE_SIGNAL_RELAY_ENDPOINTS).toEqual([]);
  });

  it("rejects a relay endpoint list that is not a JSON array of strings", () => {
    expect(() => setup({ WORKLOAD_ABUSE_SIGNAL_RELAY_ENDPOINTS: "10.0.0.7" })).toThrow(/ip or ip:port/);
    expect(() => setup({ WORKLOAD_ABUSE_SIGNAL_RELAY_ENDPOINTS: JSON.stringify([443]) })).toThrow(/ip or ip:port/);
  });

  it("rejects a signature document that is not JSON", () => {
    expect(() => setup({ WORKLOAD_ABUSE_SIGNATURES: "not json" })).toThrow(/valid signature document/);
  });

  it("rejects a signature whose pattern is not a valid regex", () => {
    const document = JSON.stringify({ hard: [{ category: "broken", pattern: "(" }] });

    expect(() => setup({ WORKLOAD_ABUSE_SIGNATURES: document })).toThrow(/invalid pattern for hard\/broken/);
  });

  it("parses the initial delay list and rejects negative or blank entries", () => {
    expect(setup({ WORKLOAD_ABUSE_PROBE_INITIAL_DELAYS_MIN: "2, 10" }).WORKLOAD_ABUSE_PROBE_INITIAL_DELAYS_MIN).toEqual([2, 10]);
    expect(() => setup({ WORKLOAD_ABUSE_PROBE_INITIAL_DELAYS_MIN: "2,-1" })).toThrow(/non-negative integers/);
    expect(() => setup({ WORKLOAD_ABUSE_PROBE_INITIAL_DELAYS_MIN: "1,,2" })).toThrow(/non-negative integers/);
  });

  it("falls back to the default schedule when the initial delay setting is blank", () => {
    expect(setup({ WORKLOAD_ABUSE_PROBE_INITIAL_DELAYS_MIN: " " }).WORKLOAD_ABUSE_PROBE_INITIAL_DELAYS_MIN).toEqual([5, 20, 60]);
  });

  it("falls back to the behavioural signal defaults when those variables are set but blank", () => {
    const config = setup({
      WORKLOAD_ABUSE_BEHAVIOURAL_SIGNALS_ENABLED: "",
      WORKLOAD_ABUSE_SIGNAL_ACCEL_MIN_VRAM_MB: "",
      WORKLOAD_ABUSE_SIGNAL_ARTIFACT_MIN_MB: " "
    });

    expect(config.WORKLOAD_ABUSE_BEHAVIOURAL_SIGNALS_ENABLED).toBe(false);
    expect(config.WORKLOAD_ABUSE_SIGNAL_ACCEL_MIN_VRAM_MB).toBe(1024);
    expect(config.WORKLOAD_ABUSE_SIGNAL_ARTIFACT_MIN_MB).toBe(256);
  });

  it("falls back to the enforcement defaults when those variables are set but blank", () => {
    const config = setup({
      WORKLOAD_ABUSE_BEHAVIOURAL_ENFORCEMENT_ENABLED: "",
      WORKLOAD_ABUSE_BEHAVIOURAL_AGREEMENT_PROBES: "",
      WORKLOAD_ABUSE_BEHAVIOURAL_MIN_WINDOW_MINUTES: " "
    });

    expect(config.WORKLOAD_ABUSE_BEHAVIOURAL_ENFORCEMENT_ENABLED).toBe(false);
    expect(config.WORKLOAD_ABUSE_BEHAVIOURAL_AGREEMENT_PROBES).toBe(3);
    expect(config.WORKLOAD_ABUSE_BEHAVIOURAL_MIN_WINDOW_MINUTES).toBe(120);
  });

  it("still reads the enforcement variables when they carry a value", () => {
    const config = setup({
      WORKLOAD_ABUSE_BEHAVIOURAL_ENFORCEMENT_ENABLED: "true",
      WORKLOAD_ABUSE_BEHAVIOURAL_AGREEMENT_PROBES: "5",
      WORKLOAD_ABUSE_BEHAVIOURAL_MIN_WINDOW_MINUTES: "240"
    });

    expect(config.WORKLOAD_ABUSE_BEHAVIOURAL_ENFORCEMENT_ENABLED).toBe(true);
    expect(config.WORKLOAD_ABUSE_BEHAVIOURAL_AGREEMENT_PROBES).toBe(5);
    expect(config.WORKLOAD_ABUSE_BEHAVIOURAL_MIN_WINDOW_MINUTES).toBe(240);
  });

  it("still reads the behavioural signal variables when they carry a value", () => {
    const config = setup({
      WORKLOAD_ABUSE_BEHAVIOURAL_SIGNALS_ENABLED: "true",
      WORKLOAD_ABUSE_SIGNAL_ACCEL_MIN_VRAM_MB: "2048",
      WORKLOAD_ABUSE_SIGNAL_ARTIFACT_MIN_MB: "512"
    });

    expect(config.WORKLOAD_ABUSE_BEHAVIOURAL_SIGNALS_ENABLED).toBe(true);
    expect(config.WORKLOAD_ABUSE_SIGNAL_ACCEL_MIN_VRAM_MB).toBe(2048);
    expect(config.WORKLOAD_ABUSE_SIGNAL_ARTIFACT_MIN_MB).toBe(512);
  });

  it("leaves the sign-up review off when its variables are unset or blank", () => {
    const unset = setup();
    const blank = setup({ WORKLOAD_ABUSE_SIGNUP_REVIEW_WINDOW_MINUTES: " ", WORKLOAD_ABUSE_SIGNUP_REVIEW_SLACK_WEBHOOK_URL: "" });

    expect(unset.WORKLOAD_ABUSE_SIGNUP_REVIEW_WINDOW_MINUTES).toBeUndefined();
    expect(unset.WORKLOAD_ABUSE_SIGNUP_REVIEW_SLACK_WEBHOOK_URL).toBeUndefined();
    expect(blank.WORKLOAD_ABUSE_SIGNUP_REVIEW_WINDOW_MINUTES).toBeUndefined();
    expect(blank.WORKLOAD_ABUSE_SIGNUP_REVIEW_SLACK_WEBHOOK_URL).toBeUndefined();
  });

  it("reads the sign-up review variables when they carry a value", () => {
    const config = setup({
      WORKLOAD_ABUSE_SIGNUP_REVIEW_WINDOW_MINUTES: "7",
      WORKLOAD_ABUSE_SIGNUP_REVIEW_SLACK_WEBHOOK_URL: "https://hooks.slack.test/review"
    });

    expect(config.WORKLOAD_ABUSE_SIGNUP_REVIEW_WINDOW_MINUTES).toBe(7);
    expect(config.WORKLOAD_ABUSE_SIGNUP_REVIEW_SLACK_WEBHOOK_URL).toBe("https://hooks.slack.test/review");
  });

  it("rejects a sign-up review window that is not a positive integer", () => {
    expect(() => setup({ WORKLOAD_ABUSE_SIGNUP_REVIEW_WINDOW_MINUTES: "0" })).toThrow(/WORKLOAD_ABUSE_SIGNUP_REVIEW_WINDOW_MINUTES/);
    expect(() => setup({ WORKLOAD_ABUSE_SIGNUP_REVIEW_WINDOW_MINUTES: "1.5" })).toThrow(/WORKLOAD_ABUSE_SIGNUP_REVIEW_WINDOW_MINUTES/);
  });

  it("caps the sign-up review window at seven days", () => {
    expect(setup({ WORKLOAD_ABUSE_SIGNUP_REVIEW_WINDOW_MINUTES: "10080" }).WORKLOAD_ABUSE_SIGNUP_REVIEW_WINDOW_MINUTES).toBe(10080);
    expect(() => setup({ WORKLOAD_ABUSE_SIGNUP_REVIEW_WINDOW_MINUTES: "10081" })).toThrow(/WORKLOAD_ABUSE_SIGNUP_REVIEW_WINDOW_MINUTES/);
  });

  it("remembers a deleted trial account for 30 days, with a 24 hour cooldown and one return, when the variables are unset or blank", () => {
    const unset = setup();
    const blank = setup({
      WORKLOAD_ABUSE_DELETED_TRIAL_MEMORY_DAYS: " ",
      WORKLOAD_ABUSE_DELETED_TRIAL_COOLDOWN_HOURS: "",
      WORKLOAD_ABUSE_DELETED_TRIAL_MAX_RETURNS: " "
    });

    expect([
      unset.WORKLOAD_ABUSE_DELETED_TRIAL_MEMORY_DAYS,
      unset.WORKLOAD_ABUSE_DELETED_TRIAL_COOLDOWN_HOURS,
      unset.WORKLOAD_ABUSE_DELETED_TRIAL_MAX_RETURNS,
      blank.WORKLOAD_ABUSE_DELETED_TRIAL_MEMORY_DAYS,
      blank.WORKLOAD_ABUSE_DELETED_TRIAL_COOLDOWN_HOURS,
      blank.WORKLOAD_ABUSE_DELETED_TRIAL_MAX_RETURNS
    ]).toEqual([30, 24, 1, 30, 24, 1]);
  });

  it("accepts a memory of 0 days, which keeps no record of a deleted trial account", () => {
    expect(setup({ WORKLOAD_ABUSE_DELETED_TRIAL_MEMORY_DAYS: "0" }).WORKLOAD_ABUSE_DELETED_TRIAL_MEMORY_DAYS).toBe(0);
  });

  it("reads the deleted trial account settings when they carry a value", () => {
    const config = setup({
      WORKLOAD_ABUSE_DELETED_TRIAL_MEMORY_DAYS: "11",
      WORKLOAD_ABUSE_DELETED_TRIAL_COOLDOWN_HOURS: "5",
      WORKLOAD_ABUSE_DELETED_TRIAL_MAX_RETURNS: "0"
    });

    expect(config).toMatchObject({
      WORKLOAD_ABUSE_DELETED_TRIAL_MEMORY_DAYS: 11,
      WORKLOAD_ABUSE_DELETED_TRIAL_COOLDOWN_HOURS: 5,
      WORKLOAD_ABUSE_DELETED_TRIAL_MAX_RETURNS: 0
    });
  });

  it("leaves the e2e inbox domain unset unless it is given, and reads it in lower case", () => {
    expect(setup().WORKLOAD_ABUSE_E2E_EMAIL_DOMAIN).toBeUndefined();
    expect(setup({ WORKLOAD_ABUSE_E2E_EMAIL_DOMAIN: " " }).WORKLOAD_ABUSE_E2E_EMAIL_DOMAIN).toBeUndefined();
    expect(setup({ WORKLOAD_ABUSE_E2E_EMAIL_DOMAIN: " E2E.Akash.Test " }).WORKLOAD_ABUSE_E2E_EMAIL_DOMAIN).toBe("e2e.akash.test");
  });

  it.each(["akash", "@e2e.akash.test", "e2e.akash.test/", "*.akash.test", "e2e..test"])("rejects %s as the e2e inbox domain", value => {
    expect(() => setup({ WORKLOAD_ABUSE_E2E_EMAIL_DOMAIN: value })).toThrow(/WORKLOAD_ABUSE_E2E_EMAIL_DOMAIN/);
  });

  it("caps the deleted trial account memory at a year and its cooldown at a year of hours", () => {
    const config = setup({ WORKLOAD_ABUSE_DELETED_TRIAL_MEMORY_DAYS: "365", WORKLOAD_ABUSE_DELETED_TRIAL_COOLDOWN_HOURS: "8760" });

    expect([config.WORKLOAD_ABUSE_DELETED_TRIAL_MEMORY_DAYS, config.WORKLOAD_ABUSE_DELETED_TRIAL_COOLDOWN_HOURS]).toEqual([365, 8760]);
    expect(() => setup({ WORKLOAD_ABUSE_DELETED_TRIAL_MEMORY_DAYS: "366" })).toThrow(/WORKLOAD_ABUSE_DELETED_TRIAL_MEMORY_DAYS/);
    expect(() => setup({ WORKLOAD_ABUSE_DELETED_TRIAL_COOLDOWN_HOURS: "8761" })).toThrow(/WORKLOAD_ABUSE_DELETED_TRIAL_COOLDOWN_HOURS/);
  });

  it.each([
    ["WORKLOAD_ABUSE_DELETED_TRIAL_MEMORY_DAYS", "-1"],
    ["WORKLOAD_ABUSE_DELETED_TRIAL_MEMORY_DAYS", "1.5"],
    ["WORKLOAD_ABUSE_DELETED_TRIAL_COOLDOWN_HOURS", "0"],
    ["WORKLOAD_ABUSE_DELETED_TRIAL_COOLDOWN_HOURS", "1.5"],
    ["WORKLOAD_ABUSE_DELETED_TRIAL_MAX_RETURNS", "-1"],
    ["WORKLOAD_ABUSE_DELETED_TRIAL_MAX_RETURNS", "1.5"]
  ])("rejects %s set to %s", (name, value) => {
    expect(() => setup({ [name]: value })).toThrow(new RegExp(name));
  });

  it("matches deleted trial accounts by fingerprint unless switched off", () => {
    expect(setup().WORKLOAD_ABUSE_DELETED_TRIAL_MATCH_FINGERPRINT).toBe(true);
    expect(setup({ WORKLOAD_ABUSE_DELETED_TRIAL_MATCH_FINGERPRINT: " " }).WORKLOAD_ABUSE_DELETED_TRIAL_MATCH_FINGERPRINT).toBe(true);
    expect(setup({ WORKLOAD_ABUSE_DELETED_TRIAL_MATCH_FINGERPRINT: "false" }).WORKLOAD_ABUSE_DELETED_TRIAL_MATCH_FINGERPRINT).toBe(false);
    expect(() => setup({ WORKLOAD_ABUSE_DELETED_TRIAL_MATCH_FINGERPRINT: "off" })).toThrow(/WORKLOAD_ABUSE_DELETED_TRIAL_MATCH_FINGERPRINT/);
  });

  it("only reports a deleted trial account match by browser id unless told otherwise", () => {
    expect(setup().WORKLOAD_ABUSE_DELETED_TRIAL_BROWSER_MATCH_MODE).toBe("report");
    expect(setup({ WORKLOAD_ABUSE_DELETED_TRIAL_BROWSER_MATCH_MODE: " " }).WORKLOAD_ABUSE_DELETED_TRIAL_BROWSER_MATCH_MODE).toBe("report");
    expect(setup({ WORKLOAD_ABUSE_DELETED_TRIAL_BROWSER_MATCH_MODE: "off" }).WORKLOAD_ABUSE_DELETED_TRIAL_BROWSER_MATCH_MODE).toBe("off");
    expect(setup({ WORKLOAD_ABUSE_DELETED_TRIAL_BROWSER_MATCH_MODE: "enforce" }).WORKLOAD_ABUSE_DELETED_TRIAL_BROWSER_MATCH_MODE).toBe("enforce");
    expect(() => setup({ WORKLOAD_ABUSE_DELETED_TRIAL_BROWSER_MATCH_MODE: "true" })).toThrow(/WORKLOAD_ABUSE_DELETED_TRIAL_BROWSER_MATCH_MODE/);
  });

  it("posts the daily summary at 13:00 UTC unless another hour is set", () => {
    expect(setup().WORKLOAD_ABUSE_DAILY_SUMMARY_HOUR_UTC).toBe(13);
    expect(setup({ WORKLOAD_ABUSE_DAILY_SUMMARY_HOUR_UTC: " " }).WORKLOAD_ABUSE_DAILY_SUMMARY_HOUR_UTC).toBe(13);
    expect(setup({ WORKLOAD_ABUSE_DAILY_SUMMARY_HOUR_UTC: "0" }).WORKLOAD_ABUSE_DAILY_SUMMARY_HOUR_UTC).toBe(0);
    expect(setup({ WORKLOAD_ABUSE_DAILY_SUMMARY_HOUR_UTC: "23" }).WORKLOAD_ABUSE_DAILY_SUMMARY_HOUR_UTC).toBe(23);
  });

  it("rejects a daily summary hour outside the day or between whole hours", () => {
    expect(() => setup({ WORKLOAD_ABUSE_DAILY_SUMMARY_HOUR_UTC: "-1" })).toThrow(/WORKLOAD_ABUSE_DAILY_SUMMARY_HOUR_UTC/);
    expect(() => setup({ WORKLOAD_ABUSE_DAILY_SUMMARY_HOUR_UTC: "24" })).toThrow(/WORKLOAD_ABUSE_DAILY_SUMMARY_HOUR_UTC/);
    expect(() => setup({ WORKLOAD_ABUSE_DAILY_SUMMARY_HOUR_UTC: "12.5" })).toThrow(/WORKLOAD_ABUSE_DAILY_SUMMARY_HOUR_UTC/);
  });

  it("defaults the sign-up hold to report only from the third linked account when its variables are unset or blank", () => {
    const unset = setup();
    const blank = setup({ WORKLOAD_ABUSE_SIGNUP_HOLD_MODE: " ", WORKLOAD_ABUSE_SIGNUP_HOLD_MIN_LINKED_ACCOUNTS: "" });

    expect(unset.WORKLOAD_ABUSE_SIGNUP_HOLD_MODE).toBe("report");
    expect(unset.WORKLOAD_ABUSE_SIGNUP_HOLD_MIN_LINKED_ACCOUNTS).toBe(2);
    expect(blank.WORKLOAD_ABUSE_SIGNUP_HOLD_MODE).toBe("report");
    expect(blank.WORKLOAD_ABUSE_SIGNUP_HOLD_MIN_LINKED_ACCOUNTS).toBe(2);
  });

  it("reads the sign-up hold variables when they carry a value", () => {
    const config = setup({ WORKLOAD_ABUSE_SIGNUP_HOLD_MODE: "enforce", WORKLOAD_ABUSE_SIGNUP_HOLD_MIN_LINKED_ACCOUNTS: "4" });

    expect(config.WORKLOAD_ABUSE_SIGNUP_HOLD_MODE).toBe("enforce");
    expect(config.WORKLOAD_ABUSE_SIGNUP_HOLD_MIN_LINKED_ACCOUNTS).toBe(4);
    expect(setup({ WORKLOAD_ABUSE_SIGNUP_HOLD_MODE: "off" }).WORKLOAD_ABUSE_SIGNUP_HOLD_MODE).toBe("off");
  });

  it("rejects an unknown sign-up hold mode or a threshold that is not a positive integer", () => {
    expect(() => setup({ WORKLOAD_ABUSE_SIGNUP_HOLD_MODE: "detect" })).toThrow(/WORKLOAD_ABUSE_SIGNUP_HOLD_MODE/);
    expect(() => setup({ WORKLOAD_ABUSE_SIGNUP_HOLD_MIN_LINKED_ACCOUNTS: "0" })).toThrow(/WORKLOAD_ABUSE_SIGNUP_HOLD_MIN_LINKED_ACCOUNTS/);
    expect(() => setup({ WORKLOAD_ABUSE_SIGNUP_HOLD_MIN_LINKED_ACCOUNTS: "1.5" })).toThrow(/WORKLOAD_ABUSE_SIGNUP_HOLD_MIN_LINKED_ACCOUNTS/);
  });

  it("defaults the generated email tag hold to report when unset or blank", () => {
    expect(setup().WORKLOAD_ABUSE_GENERATED_EMAIL_TAG_HOLD_MODE).toBe("report");
    expect(setup({ WORKLOAD_ABUSE_GENERATED_EMAIL_TAG_HOLD_MODE: " " }).WORKLOAD_ABUSE_GENERATED_EMAIL_TAG_HOLD_MODE).toBe("report");
  });

  it("reads the generated email tag hold mode and rejects an unknown one", () => {
    expect(setup({ WORKLOAD_ABUSE_GENERATED_EMAIL_TAG_HOLD_MODE: "enforce" }).WORKLOAD_ABUSE_GENERATED_EMAIL_TAG_HOLD_MODE).toBe("enforce");
    expect(setup({ WORKLOAD_ABUSE_GENERATED_EMAIL_TAG_HOLD_MODE: "off" }).WORKLOAD_ABUSE_GENERATED_EMAIL_TAG_HOLD_MODE).toBe("off");
    expect(() => setup({ WORKLOAD_ABUSE_GENERATED_EMAIL_TAG_HOLD_MODE: "detect" })).toThrow(/WORKLOAD_ABUSE_GENERATED_EMAIL_TAG_HOLD_MODE/);
  });

  it("defaults the email domain hold to report when unset or blank", () => {
    expect(setup().WORKLOAD_ABUSE_EMAIL_DOMAIN_HOLD_MODE).toBe("report");
    expect(setup({ WORKLOAD_ABUSE_EMAIL_DOMAIN_HOLD_MODE: " " }).WORKLOAD_ABUSE_EMAIL_DOMAIN_HOLD_MODE).toBe("report");
  });

  it("reads the email domain hold mode and rejects an unknown one", () => {
    expect(setup({ WORKLOAD_ABUSE_EMAIL_DOMAIN_HOLD_MODE: "enforce" }).WORKLOAD_ABUSE_EMAIL_DOMAIN_HOLD_MODE).toBe("enforce");
    expect(setup({ WORKLOAD_ABUSE_EMAIL_DOMAIN_HOLD_MODE: "off" }).WORKLOAD_ABUSE_EMAIL_DOMAIN_HOLD_MODE).toBe("off");
    expect(() => setup({ WORKLOAD_ABUSE_EMAIL_DOMAIN_HOLD_MODE: "detect" })).toThrow(/WORKLOAD_ABUSE_EMAIL_DOMAIN_HOLD_MODE/);
  });

  it("defaults the held sign-up domain block to report when unset or blank", () => {
    expect(setup().WORKLOAD_ABUSE_HELD_SIGNUP_DOMAIN_BLOCK_MODE).toBe("report");
    expect(setup({ WORKLOAD_ABUSE_HELD_SIGNUP_DOMAIN_BLOCK_MODE: " " }).WORKLOAD_ABUSE_HELD_SIGNUP_DOMAIN_BLOCK_MODE).toBe("report");
  });

  it("reads the held sign-up domain block mode and rejects an unknown one", () => {
    expect(setup({ WORKLOAD_ABUSE_HELD_SIGNUP_DOMAIN_BLOCK_MODE: "enforce" }).WORKLOAD_ABUSE_HELD_SIGNUP_DOMAIN_BLOCK_MODE).toBe("enforce");
    expect(setup({ WORKLOAD_ABUSE_HELD_SIGNUP_DOMAIN_BLOCK_MODE: "off" }).WORKLOAD_ABUSE_HELD_SIGNUP_DOMAIN_BLOCK_MODE).toBe("off");
    expect(() => setup({ WORKLOAD_ABUSE_HELD_SIGNUP_DOMAIN_BLOCK_MODE: "detect" })).toThrow(/WORKLOAD_ABUSE_HELD_SIGNUP_DOMAIN_BLOCK_MODE/);
  });

  it("defaults the email domain burst to 5 sign-ups within 24 hours when unset or blank", () => {
    const blank = setup({ WORKLOAD_ABUSE_EMAIL_DOMAIN_BURST_MIN_SIGNUPS: " ", WORKLOAD_ABUSE_EMAIL_DOMAIN_BURST_WINDOW_HOURS: " " });

    expect(setup().WORKLOAD_ABUSE_EMAIL_DOMAIN_BURST_MIN_SIGNUPS).toBe(5);
    expect(setup().WORKLOAD_ABUSE_EMAIL_DOMAIN_BURST_WINDOW_HOURS).toBe(24);
    expect(blank.WORKLOAD_ABUSE_EMAIL_DOMAIN_BURST_MIN_SIGNUPS).toBe(5);
    expect(blank.WORKLOAD_ABUSE_EMAIL_DOMAIN_BURST_WINDOW_HOURS).toBe(24);
  });

  it("reads the email domain burst and rejects a value that is not a positive integer", () => {
    const parsed = setup({ WORKLOAD_ABUSE_EMAIL_DOMAIN_BURST_MIN_SIGNUPS: "8", WORKLOAD_ABUSE_EMAIL_DOMAIN_BURST_WINDOW_HOURS: "6" });

    expect(parsed.WORKLOAD_ABUSE_EMAIL_DOMAIN_BURST_MIN_SIGNUPS).toBe(8);
    expect(parsed.WORKLOAD_ABUSE_EMAIL_DOMAIN_BURST_WINDOW_HOURS).toBe(6);
    expect(() => setup({ WORKLOAD_ABUSE_EMAIL_DOMAIN_BURST_MIN_SIGNUPS: "0" })).toThrow(/WORKLOAD_ABUSE_EMAIL_DOMAIN_BURST_MIN_SIGNUPS/);
    expect(() => setup({ WORKLOAD_ABUSE_EMAIL_DOMAIN_BURST_WINDOW_HOURS: "1.5" })).toThrow(/WORKLOAD_ABUSE_EMAIL_DOMAIN_BURST_WINDOW_HOURS/);
  });

  it("reports a sign-up on a mail provider that is at least half blocked unless told otherwise", () => {
    const blank = setup({ WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_HOLD_MODE: " ", WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_MIN_BLOCKED_SHARE: "" });

    expect([
      setup().WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_HOLD_MODE,
      setup().WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_MIN_BLOCKED_SHARE,
      blank.WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_HOLD_MODE,
      blank.WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_MIN_BLOCKED_SHARE
    ]).toEqual(["report", 0.5, "report", 0.5]);
  });

  it("asks for two blocked domains on a shared mail provider unless told otherwise", () => {
    expect(setup().WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_MIN_BLOCKED_DOMAINS).toBe(2);
    expect(setup({ WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_MIN_BLOCKED_DOMAINS: " " }).WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_MIN_BLOCKED_DOMAINS).toBe(2);
    expect(setup({ WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_MIN_BLOCKED_DOMAINS: "1" }).WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_MIN_BLOCKED_DOMAINS).toBe(1);
  });

  it.each(["off", "report", "enforce"])("reads the shared mail provider hold mode %s", mode => {
    expect(setup({ WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_HOLD_MODE: mode }).WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_HOLD_MODE).toBe(mode);
  });

  it.each([
    ["0.25", 0.25],
    ["1", 1]
  ])("reads a minimum blocked share of %s", (value, expected) => {
    expect(setup({ WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_MIN_BLOCKED_SHARE: value }).WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_MIN_BLOCKED_SHARE).toBe(expected);
  });

  it.each([
    ["WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_HOLD_MODE", "on"],
    ["WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_MIN_BLOCKED_SHARE", "0"],
    ["WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_MIN_BLOCKED_SHARE", "1.1"],
    ["WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_MIN_BLOCKED_DOMAINS", "0"],
    ["WORKLOAD_ABUSE_SHARED_MAIL_PROVIDER_MIN_BLOCKED_DOMAINS", "1.5"]
  ])("rejects %s set to %s", (name, value) => {
    expect(() => setup({ [name]: value })).toThrow(new RegExp(name));
  });

  it("reports a second sign-up from a new email domain within 24 hours unless told otherwise", () => {
    const blank = setup({
      WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_HOLD_MODE: " ",
      WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_MIN_SIGNUPS: " ",
      WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_WINDOW_HOURS: " "
    });

    expect([
      setup().WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_HOLD_MODE,
      setup().WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_MIN_SIGNUPS,
      setup().WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_WINDOW_HOURS,
      blank.WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_HOLD_MODE,
      blank.WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_MIN_SIGNUPS,
      blank.WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_WINDOW_HOURS
    ]).toEqual(["report", 2, 24, "report", 2, 24]);
  });

  it.each(["off", "report", "enforce"])("reads the new email domain hold mode %s", mode => {
    expect(setup({ WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_HOLD_MODE: mode }).WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_HOLD_MODE).toBe(mode);
  });

  it("reads the new email domain limits, from 2 sign-ups and up to seven days", () => {
    const parsed = setup({ WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_MIN_SIGNUPS: "3", WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_WINDOW_HOURS: "168" });

    expect(parsed.WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_MIN_SIGNUPS).toBe(3);
    expect(parsed.WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_WINDOW_HOURS).toBe(168);
  });

  it.each([
    ["WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_HOLD_MODE", "on"],
    ["WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_MIN_SIGNUPS", "1"],
    ["WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_MIN_SIGNUPS", "2.5"],
    ["WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_WINDOW_HOURS", "0"],
    ["WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_WINDOW_HOURS", "1.5"],
    ["WORKLOAD_ABUSE_NEW_EMAIL_DOMAIN_WINDOW_HOURS", "169"]
  ])("rejects %s set to %s", (name, value) => {
    expect(() => setup({ [name]: value })).toThrow(new RegExp(name));
  });

  it("reports a trial asked for within 60 minutes of a refused sign-up unless told otherwise", () => {
    const blank = setup({ WORKLOAD_ABUSE_REFUSED_SIGNUP_HOLD_MODE: " ", WORKLOAD_ABUSE_REFUSED_SIGNUP_HOLD_WINDOW_MINUTES: " " });

    expect([
      setup().WORKLOAD_ABUSE_REFUSED_SIGNUP_HOLD_MODE,
      setup().WORKLOAD_ABUSE_REFUSED_SIGNUP_HOLD_WINDOW_MINUTES,
      blank.WORKLOAD_ABUSE_REFUSED_SIGNUP_HOLD_MODE,
      blank.WORKLOAD_ABUSE_REFUSED_SIGNUP_HOLD_WINDOW_MINUTES
    ]).toEqual(["report", 60, "report", 60]);
  });

  it("reports a trial asked for on a device that got one in the last 30 days unless told otherwise", () => {
    const blank = setup({ WORKLOAD_ABUSE_DEVICE_TRIAL_HOLD_MODE: " ", WORKLOAD_ABUSE_DEVICE_TRIAL_HOLD_WINDOW_DAYS: " " });

    expect([
      setup().WORKLOAD_ABUSE_DEVICE_TRIAL_HOLD_MODE,
      setup().WORKLOAD_ABUSE_DEVICE_TRIAL_HOLD_WINDOW_DAYS,
      blank.WORKLOAD_ABUSE_DEVICE_TRIAL_HOLD_MODE,
      blank.WORKLOAD_ABUSE_DEVICE_TRIAL_HOLD_WINDOW_DAYS
    ]).toEqual(["report", 30, "report", 30]);
  });

  it.each(["off", "report", "enforce"])("reads the device trial hold mode %s", mode => {
    expect(setup({ WORKLOAD_ABUSE_DEVICE_TRIAL_HOLD_MODE: mode }).WORKLOAD_ABUSE_DEVICE_TRIAL_HOLD_MODE).toBe(mode);
  });

  it.each(["1", "365"])("reads a device trial hold window of %s days", days => {
    expect(setup({ WORKLOAD_ABUSE_DEVICE_TRIAL_HOLD_WINDOW_DAYS: days }).WORKLOAD_ABUSE_DEVICE_TRIAL_HOLD_WINDOW_DAYS).toBe(Number(days));
  });

  it.each([
    ["WORKLOAD_ABUSE_DEVICE_TRIAL_HOLD_MODE", "on"],
    ["WORKLOAD_ABUSE_DEVICE_TRIAL_HOLD_WINDOW_DAYS", "0"],
    ["WORKLOAD_ABUSE_DEVICE_TRIAL_HOLD_WINDOW_DAYS", "1.5"],
    ["WORKLOAD_ABUSE_DEVICE_TRIAL_HOLD_WINDOW_DAYS", "366"]
  ])("rejects %s set to %s", (name, value) => {
    expect(() => setup({ [name]: value })).toThrow(new RegExp(name));
  });

  it("reports the domain block of a terminated account unless told otherwise", () => {
    expect(setup().WORKLOAD_ABUSE_TERMINATED_ACCOUNT_DOMAIN_BLOCK_MODE).toBe("report");
    expect(setup({ WORKLOAD_ABUSE_TERMINATED_ACCOUNT_DOMAIN_BLOCK_MODE: " " }).WORKLOAD_ABUSE_TERMINATED_ACCOUNT_DOMAIN_BLOCK_MODE).toBe("report");
  });

  it.each(["off", "report", "enforce"])("reads the terminated account domain block mode %s", mode => {
    expect(setup({ WORKLOAD_ABUSE_TERMINATED_ACCOUNT_DOMAIN_BLOCK_MODE: mode }).WORKLOAD_ABUSE_TERMINATED_ACCOUNT_DOMAIN_BLOCK_MODE).toBe(mode);
  });

  it("rejects an unknown terminated account domain block mode", () => {
    expect(() => setup({ WORKLOAD_ABUSE_TERMINATED_ACCOUNT_DOMAIN_BLOCK_MODE: "on" })).toThrow(/WORKLOAD_ABUSE_TERMINATED_ACCOUNT_DOMAIN_BLOCK_MODE/);
  });

  it.each(["off", "report", "enforce"])("reads the refused sign-up hold mode %s", mode => {
    expect(setup({ WORKLOAD_ABUSE_REFUSED_SIGNUP_HOLD_MODE: mode }).WORKLOAD_ABUSE_REFUSED_SIGNUP_HOLD_MODE).toBe(mode);
  });

  it("reads the refused sign-up window, up to seven days", () => {
    expect(setup({ WORKLOAD_ABUSE_REFUSED_SIGNUP_HOLD_WINDOW_MINUTES: "10080" }).WORKLOAD_ABUSE_REFUSED_SIGNUP_HOLD_WINDOW_MINUTES).toBe(10080);
  });

  it.each([
    ["WORKLOAD_ABUSE_REFUSED_SIGNUP_HOLD_MODE", "on"],
    ["WORKLOAD_ABUSE_REFUSED_SIGNUP_HOLD_WINDOW_MINUTES", "0"],
    ["WORKLOAD_ABUSE_REFUSED_SIGNUP_HOLD_WINDOW_MINUTES", "1.5"],
    ["WORKLOAD_ABUSE_REFUSED_SIGNUP_HOLD_WINDOW_MINUTES", "10081"]
  ])("rejects %s set to %s", (name, value) => {
    expect(() => setup({ [name]: value })).toThrow(new RegExp(name));
  });

  it("reports a gpu service unreadable on two probes in a row unless told otherwise", () => {
    const blank = setup({ WORKLOAD_ABUSE_UNREADABLE_GPU_SERVICE_MODE: " ", WORKLOAD_ABUSE_UNREADABLE_GPU_SERVICE_MIN_PROBES: "" });

    expect([
      setup().WORKLOAD_ABUSE_UNREADABLE_GPU_SERVICE_MODE,
      setup().WORKLOAD_ABUSE_UNREADABLE_GPU_SERVICE_MIN_PROBES,
      blank.WORKLOAD_ABUSE_UNREADABLE_GPU_SERVICE_MODE,
      blank.WORKLOAD_ABUSE_UNREADABLE_GPU_SERVICE_MIN_PROBES
    ]).toEqual(["report", 2, "report", 2]);
  });

  it.each(["off", "report", "enforce"])("reads the unreadable gpu service mode %s", mode => {
    expect(setup({ WORKLOAD_ABUSE_UNREADABLE_GPU_SERVICE_MODE: mode }).WORKLOAD_ABUSE_UNREADABLE_GPU_SERVICE_MODE).toBe(mode);
  });

  it("reads the minimum number of unreadable probes", () => {
    expect(setup({ WORKLOAD_ABUSE_UNREADABLE_GPU_SERVICE_MIN_PROBES: "4" }).WORKLOAD_ABUSE_UNREADABLE_GPU_SERVICE_MIN_PROBES).toBe(4);
  });

  it.each([
    ["WORKLOAD_ABUSE_UNREADABLE_GPU_SERVICE_MODE", "on"],
    ["WORKLOAD_ABUSE_UNREADABLE_GPU_SERVICE_MIN_PROBES", "1"],
    ["WORKLOAD_ABUSE_UNREADABLE_GPU_SERVICE_MIN_PROBES", "2.5"]
  ])("rejects %s set to %s", (name, value) => {
    expect(() => setup({ [name]: value })).toThrow(new RegExp(name));
  });

  it("reports remote-login scans of ten hosts on the ssh, telnet, rdp and vnc ports unless told otherwise", () => {
    const blank = setup({ WORKLOAD_ABUSE_OUTBOUND_SCAN_MODE: " ", WORKLOAD_ABUSE_OUTBOUND_SCAN_PORTS: "", WORKLOAD_ABUSE_OUTBOUND_SCAN_MIN_HOSTS: "" });
    const expected = { mode: "report", ports: [22, 23, 2222, 3389, 5900], minHosts: 10 };

    expect(readOutboundScan(setup())).toEqual(expected);
    expect(readOutboundScan(blank)).toEqual(expected);
  });

  it.each(["off", "report", "enforce"])("reads the outbound scan mode %s", mode => {
    expect(setup({ WORKLOAD_ABUSE_OUTBOUND_SCAN_MODE: mode }).WORKLOAD_ABUSE_OUTBOUND_SCAN_MODE).toBe(mode);
  });

  it("reads the outbound scan ports and minimum hosts", () => {
    const config = setup({ WORKLOAD_ABUSE_OUTBOUND_SCAN_PORTS: " 1, 25 ,65535", WORKLOAD_ABUSE_OUTBOUND_SCAN_MIN_HOSTS: "3" });

    expect(config.WORKLOAD_ABUSE_OUTBOUND_SCAN_PORTS).toEqual([1, 25, 65535]);
    expect(config.WORKLOAD_ABUSE_OUTBOUND_SCAN_MIN_HOSTS).toBe(3);
  });

  it("accepts a minimum of 80 hosts, the most the connection listing can show", () => {
    expect(setup({ WORKLOAD_ABUSE_OUTBOUND_SCAN_MIN_HOSTS: "80" }).WORKLOAD_ABUSE_OUTBOUND_SCAN_MIN_HOSTS).toBe(80);
  });

  it.each([
    ["WORKLOAD_ABUSE_OUTBOUND_SCAN_MODE", "on"],
    ["WORKLOAD_ABUSE_OUTBOUND_SCAN_PORTS", "22,ssh"],
    ["WORKLOAD_ABUSE_OUTBOUND_SCAN_PORTS", "22,,23"],
    ["WORKLOAD_ABUSE_OUTBOUND_SCAN_PORTS", "0"],
    ["WORKLOAD_ABUSE_OUTBOUND_SCAN_PORTS", "65536"],
    ["WORKLOAD_ABUSE_OUTBOUND_SCAN_MIN_HOSTS", "2"],
    ["WORKLOAD_ABUSE_OUTBOUND_SCAN_MIN_HOSTS", "3.5"],
    ["WORKLOAD_ABUSE_OUTBOUND_SCAN_MIN_HOSTS", "81"]
  ])("rejects %s set to %s", (name, value) => {
    expect(() => setup({ [name]: value })).toThrow(new RegExp(name));
  });

  it("requires an account hash secret of at least 32 characters", () => {
    const secret = "s".repeat(32);

    expect(setup({ WORKLOAD_ABUSE_ACCOUNT_HASH_SECRET: secret }).WORKLOAD_ABUSE_ACCOUNT_HASH_SECRET).toBe(secret);
    expect(() => setup({ WORKLOAD_ABUSE_ACCOUNT_HASH_SECRET: "s".repeat(31) })).toThrow(/WORKLOAD_ABUSE_ACCOUNT_HASH_SECRET/);
    expect(() => setup({ WORKLOAD_ABUSE_ACCOUNT_HASH_SECRET: " " })).toThrow(/WORKLOAD_ABUSE_ACCOUNT_HASH_SECRET/);
  });

  function readOutboundScan(config: ReturnType<typeof setup>) {
    return {
      mode: config.WORKLOAD_ABUSE_OUTBOUND_SCAN_MODE,
      ports: config.WORKLOAD_ABUSE_OUTBOUND_SCAN_PORTS,
      minHosts: config.WORKLOAD_ABUSE_OUTBOUND_SCAN_MIN_HOSTS
    };
  }

  function setup(input: Record<string, string> = {}) {
    return envSchema.parse({ WORKLOAD_ABUSE_ACCOUNT_HASH_SECRET: "a".repeat(32), ...input });
  }
});
