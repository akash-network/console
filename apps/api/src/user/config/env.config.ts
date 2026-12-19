import { z } from "@hono/zod-openapi";

/** ISO 3166-1 alpha-2 codes, matched against the country Cloudflare reports for the visitor. */
const DEFAULT_SANCTIONED_COUNTRY_CODES = "CU,IR,KP";

/** ISO 3166-2 codes for Crimea, Sevastopol, Donetsk and Luhansk; matching them needs Cloudflare's visitor location headers turned on. */
const DEFAULT_SANCTIONED_SUBDIVISION_CODES = "UA-43,UA-40,UA-14,UA-09";

function blankToUndefined(value: unknown): unknown {
  return typeof value === "string" && value.trim() === "" ? undefined : value;
}

function toUpperCaseCodes(raw: string): string[] {
  return raw
    .split(",")
    .map(code => code.trim().toUpperCase())
    .filter(Boolean);
}

export const envSchema = z.object({
  EMAIL_UNSUBSCRIBE_SECRET: z.string().optional(),
  /** `report` only logs and alerts, so a rollout can confirm the geo headers reach the API before any account is suspended. */
  SANCTIONED_REGION_SCREENING_MODE: z.preprocess(blankToUndefined, z.enum(["off", "report", "enforce"]).default("report")),
  SANCTIONED_COUNTRY_CODES: z.preprocess(blankToUndefined, z.string().default(DEFAULT_SANCTIONED_COUNTRY_CODES).transform(toUpperCaseCodes)),
  SANCTIONED_SUBDIVISION_CODES: z.preprocess(blankToUndefined, z.string().default(DEFAULT_SANCTIONED_SUBDIVISION_CODES).transform(toUpperCaseCodes)),
  SANCTIONED_REGION_SLACK_WEBHOOK_URL: z.preprocess(blankToUndefined, z.string().url().optional())
});

export type UserConfig = z.infer<typeof envSchema>;
