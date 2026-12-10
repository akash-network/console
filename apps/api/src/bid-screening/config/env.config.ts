import { z } from "@hono/zod-openapi";

function blankToUndefined(value: unknown): unknown {
  return value === "" ? undefined : value;
}

export const envSchema = z.object({
  PROVIDER_INVENTORY_API_URL: z.string().url(),
  /** `report` only logs a provider that stopped bidding on user deployments; `enforce` also flags it as not bidding. */
  PROVIDER_SILENT_ON_USER_DEPLOYMENTS_MODE: z.preprocess(blankToUndefined, z.enum(["off", "report", "enforce"]).default("report"))
});

export type BidScreeningConfig = z.infer<typeof envSchema>;
