import { z } from "@hono/zod-openapi";

const uptimeRatio = (window: string) =>
  z
    .number()
    .min(0)
    .max(1)
    .nullable()
    .openapi({
      description: `Share of the last ${window} the provider was reachable, counted from when the inventory started tracking it if that is more recent; null when it has not been tracked for any of it`,
      example: 0.9965
    });

export const ProviderUptimeParamsSchema = z.object({
  owner: z.string().min(1).openapi({ description: "Provider address", example: "akash1q7spv2cw06yszgfp4f9ed59lkka6ytn8g4tkjf" })
});
export type ProviderUptimeParams = z.infer<typeof ProviderUptimeParamsSchema>;

const ProviderUptimeSchema = z.object({
  owner: z.string().openapi({ description: "Provider address", example: "akash1q7spv2cw06yszgfp4f9ed59lkka6ytn8g4tkjf" }),
  uptime1d: uptimeRatio("24 hours"),
  uptime7d: uptimeRatio("7 days"),
  uptime30d: uptimeRatio("30 days")
});

export const ProviderUptimeListResponseSchema = z.object({
  providers: z.array(ProviderUptimeSchema)
});
export type ProviderUptimeListResponse = z.infer<typeof ProviderUptimeListResponseSchema>;

const UptimeCheckPointSchema = z.object({
  checkDate: z.string().datetime().openapi({ description: "End of the 15-minute step this point stands for", example: "2026-01-01T00:15:00.000Z" }),
  isOnline: z.boolean().openapi({ description: "False when the provider was unreachable at any time during the step" })
});

export const ProviderUptimeDetailResponseSchema = ProviderUptimeSchema.extend({
  timeline: z.array(UptimeCheckPointSchema).openapi({
    description: "One point per 15 minutes over the last 24 hours, oldest first, leaving out steps from before the inventory started tracking the provider"
  })
});
export type ProviderUptimeDetailResponse = z.infer<typeof ProviderUptimeDetailResponseSchema>;
