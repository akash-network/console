import { z } from "zod";

import { unsetWhenEmpty } from "@src/lib/unset-when-empty/unset-when-empty";

export const schema = z
  .object({
    API_NODE_ENDPOINT: z.string(),
    CONSOLE_WEB_URL: z.string(),
    DEPLOYMENT_BALANCE_BLOCKS_THROTTLE: z.coerce.number().optional().default(10),
    CONSOLE_API_BASE_URL: unsetWhenEmpty(z.string().url()),
    CONSOLE_API_INTERNAL_TOKEN: unsetWhenEmpty(z.string()),
    /** Kept short because an alert's email waits on the lookup of the deployment's name. */
    CONSOLE_API_TIMEOUT_MS: z.coerce.number().int().positive().optional().default(2000),
    /** Bounds the whole lookup, retries included, because an alert's email waits on the provider's host. */
    PROVIDER_HOST_LOOKUP_TIMEOUT_MS: z.coerce.number().int().positive().optional().default(2000),
    /** Long enough for a deployment's lease-closed and deployment-closed events, which arrive on separate queues, to land in one email. */
    CLOSURE_ALERT_HOLD_SECONDS: z.coerce.number().int().positive().optional().default(120),
    CLOSURE_ALERT_DIGEST_WINDOW_SECONDS: z.coerce.number().int().positive().optional().default(3600),
    PROVIDER_MAINTENANCE_ALERTS_ENABLED: z
      .enum(["true", "false"])
      .optional()
      .default("false")
      .transform(value => value === "true"),
    PROVIDER_TIER_DEMOTION_ALERTS_ENABLED: z
      .enum(["true", "false"])
      .optional()
      .default("false")
      .transform(value => value === "true"),
    PROVIDER_TIER_DEMOTION_POLL_INTERVAL_MS: z.coerce.number().int().positive().optional().default(15000),
    PROVIDER_TIER_DEMOTION_PAGE_SIZE: z.coerce.number().int().min(1).max(100).optional().default(100)
  })
  .superRefine((env, context) => {
    if (env.PROVIDER_TIER_DEMOTION_ALERTS_ENABLED && !env.CONSOLE_API_BASE_URL) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CONSOLE_API_BASE_URL"],
        message: "CONSOLE_API_BASE_URL is required when provider tier-demotion alerts are enabled"
      });
    }
  });

export type AlertEnvConfig = z.infer<typeof schema>;
