import { describe, expect, it } from "vitest";

import { envSchema } from "./env.config";

describe("user env config", () => {
  it("screens for Cuba, Iran, North Korea, Crimea, Sevastopol, Donetsk and Luhansk in report mode by default", () => {
    const config = envSchema.parse({});

    expect(config.SANCTIONED_REGION_SCREENING_MODE).toBe("report");
    expect(config.SANCTIONED_COUNTRY_CODES).toEqual(["CU", "IR", "KP"]);
    expect(config.SANCTIONED_SUBDIVISION_CODES).toEqual(["UA-43", "UA-40", "UA-14", "UA-09"]);
    expect(config.SANCTIONED_REGION_SLACK_WEBHOOK_URL).toBeUndefined();
  });

  it("treats blank values as unset", () => {
    const config = envSchema.parse({
      SANCTIONED_REGION_SCREENING_MODE: " ",
      SANCTIONED_COUNTRY_CODES: "",
      SANCTIONED_SUBDIVISION_CODES: "",
      SANCTIONED_REGION_SLACK_WEBHOOK_URL: ""
    });

    expect(config.SANCTIONED_REGION_SCREENING_MODE).toBe("report");
    expect(config.SANCTIONED_COUNTRY_CODES).toEqual(["CU", "IR", "KP"]);
    expect(config.SANCTIONED_SUBDIVISION_CODES).toEqual(["UA-43", "UA-40", "UA-14", "UA-09"]);
    expect(config.SANCTIONED_REGION_SLACK_WEBHOOK_URL).toBeUndefined();
  });

  it("parses configured lists into trimmed upper-case codes, dropping empty entries", () => {
    const config = envSchema.parse({
      SANCTIONED_REGION_SCREENING_MODE: "enforce",
      SANCTIONED_COUNTRY_CODES: " ir, sy ,,",
      SANCTIONED_SUBDIVISION_CODES: "ua-43",
      SANCTIONED_REGION_SLACK_WEBHOOK_URL: "https://hooks.slack.test/services/T/B/x"
    });

    expect(config.SANCTIONED_REGION_SCREENING_MODE).toBe("enforce");
    expect(config.SANCTIONED_COUNTRY_CODES).toEqual(["IR", "SY"]);
    expect(config.SANCTIONED_SUBDIVISION_CODES).toEqual(["UA-43"]);
    expect(config.SANCTIONED_REGION_SLACK_WEBHOOK_URL).toBe("https://hooks.slack.test/services/T/B/x");
  });

  it.each([
    ["a country list with another separator", { SANCTIONED_COUNTRY_CODES: "IR;KP" }],
    ["a three-letter country code", { SANCTIONED_COUNTRY_CODES: "IR,IRN" }],
    ["a country code starting with a digit", { SANCTIONED_COUNTRY_CODES: "1T" }],
    ["a subdivision code without its country", { SANCTIONED_SUBDIVISION_CODES: "UA-43,43" }],
    ["a subdivision list with another separator", { SANCTIONED_SUBDIVISION_CODES: "UA-43 UA-40" }]
  ])("refuses %s", (_, env) => {
    expect(envSchema.safeParse(env).success).toBe(false);
  });

  it("accepts Cloudflare's codes for Tor and unknown locations as countries", () => {
    const config = envSchema.parse({ SANCTIONED_COUNTRY_CODES: "ir,t1,xx" });

    expect(config.SANCTIONED_COUNTRY_CODES).toEqual(["IR", "T1", "XX"]);
  });

  it("accepts subdivision codes with letters or up to three characters after the country", () => {
    const config = envSchema.parse({ SANCTIONED_SUBDIVISION_CODES: "ua-43,ru-mow,us-ca,fr-75c" });

    expect(config.SANCTIONED_SUBDIVISION_CODES).toEqual(["UA-43", "RU-MOW", "US-CA", "FR-75C"]);
  });

  it("refuses an unknown mode and a webhook that is not a url", () => {
    expect(envSchema.safeParse({ SANCTIONED_REGION_SCREENING_MODE: "block" }).success).toBe(false);
    expect(envSchema.safeParse({ SANCTIONED_REGION_SLACK_WEBHOOK_URL: "not-a-url" }).success).toBe(false);
  });

  it("keeps the sign-in history for 30 days unless configured otherwise", () => {
    expect(envSchema.parse({}).SIGN_IN_HISTORY_RETENTION_DAYS).toBe(30);
    expect(envSchema.parse({ SIGN_IN_HISTORY_RETENTION_DAYS: " " }).SIGN_IN_HISTORY_RETENTION_DAYS).toBe(30);
    expect(envSchema.parse({ SIGN_IN_HISTORY_RETENTION_DAYS: "3650" }).SIGN_IN_HISTORY_RETENTION_DAYS).toBe(3650);
  });

  it.each(["0", "-1", "1.5", "forever"])("refuses %s as a sign-in history retention", retention => {
    expect(envSchema.safeParse({ SIGN_IN_HISTORY_RETENTION_DAYS: retention }).success).toBe(false);
  });
});
