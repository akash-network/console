import { z } from "zod";

export const HealthzResponseSchema = z.object({
  data: z.object({
    status: z.literal("ok")
  })
});

export const HealthzStalledResponseSchema = z.object({
  data: z.object({
    status: z.literal("stalled"),
    lastProgressAt: z.string(),
    stalledForSeconds: z.number()
  })
});

export type HealthzResponse = z.infer<typeof HealthzResponseSchema>;
