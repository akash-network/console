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

  it("refuses an unknown mode and a webhook that is not a url", () => {
    expect(envSchema.safeParse({ SANCTIONED_REGION_SCREENING_MODE: "block" }).success).toBe(false);
    expect(envSchema.safeParse({ SANCTIONED_REGION_SLACK_WEBHOOK_URL: "not-a-url" }).success).toBe(false);
  });
});
