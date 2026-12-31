import { z } from "@hono/zod-openapi";

/** ISO 3166-1 alpha-2 codes, matched against the country Cloudflare reports for the visitor. */
const DEFAULT_SANCTIONED_COUNTRY_CODES = "CU,IR,KP";

/** ISO 3166-2 codes for Crimea, Sevastopol, Donetsk and Luhansk; matching them needs Cloudflare's visitor location headers turned on. */
const DEFAULT_SANCTIONED_SUBDIVISION_CODES = "UA-43,UA-40,UA-14,UA-09";

function blankToUndefined(value: unknown): unknown {
  return typeof value === "string" && value.trim() === "" ? undefined : value;
}

/** Two characters rather than two letters, so Cloudflare's `T1` (Tor) and `XX` (unknown) can be screened too. */
const COUNTRY_CODE = /^[A-Z][A-Z0-9]$/;
const ISO_SUBDIVISION_CODE = /^[A-Z]{2}-[A-Z0-9]{1,3}$/;

function toUpperCaseCodes(raw: string): string[] {
  return raw
    .split(",")
    .map(code => code.trim().toUpperCase())
    .filter(Boolean);
}

function codeListOf(defaultCodes: string, format: RegExp, formatName: string) {
  return z.preprocess(
    blankToUndefined,
    z
      .string()
      .default(defaultCodes)
      .transform(toUpperCaseCodes)
      .pipe(z.array(z.string().regex(format, `must be a comma-separated list of ${formatName} codes`)))
  );
}

export const envSchema = z.object({
  EMAIL_UNSUBSCRIBE_SECRET: z.string().optional(),
  /** `report` only logs and alerts, so a rollout can confirm the geo headers reach the API before any account is suspended. */
  SANCTIONED_REGION_SCREENING_MODE: z.preprocess(blankToUndefined, z.enum(["off", "report", "enforce"]).default("report")),
  SANCTIONED_COUNTRY_CODES: codeListOf(DEFAULT_SANCTIONED_COUNTRY_CODES, COUNTRY_CODE, "ISO 3166-1 alpha-2 or Cloudflare country"),
  SANCTIONED_SUBDIVISION_CODES: codeListOf(DEFAULT_SANCTIONED_SUBDIVISION_CODES, ISO_SUBDIVISION_CODE, "ISO 3166-2"),
  SANCTIONED_REGION_SLACK_WEBHOOK_URL: z.preprocess(blankToUndefined, z.string().url().optional()),
  SIGN_IN_HISTORY_RETENTION_DAYS: z.preprocess(blankToUndefined, z.coerce.number().int().positive().default(30))
});

export type UserConfig = z.infer<typeof envSchema>;
