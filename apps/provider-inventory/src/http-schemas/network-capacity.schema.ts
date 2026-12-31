import { z } from "@hono/zod-openapi";

import { GraceMinutesSchema } from "./grace-minutes.schema";

export const NetworkCapacityRequestSchema = z.object({
  graceMinutes: GraceMinutesSchema
});
export type NetworkCapacityRequest = z.infer<typeof NetworkCapacityRequestSchema>;

const ResourceTotalsSchema = z.object({
  active: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  available: z.number().int().nonnegative(),
  total: z.number().int().nonnegative().openapi({ description: "active + pending + available" })
});

export const NetworkCapacityResponseSchema = z.object({
  activeProviderCount: z
    .number()
    .int()
    .nonnegative()
    .openapi({ description: "Providers counted: those with a fresh stream plus those within graceMinutes, one per host URI", example: 80 }),
  nodeCount: z.number().int().nonnegative().openapi({ description: "Nodes across those providers", example: 450 }),
  resources: z
    .object({
      cpu: ResourceTotalsSchema.openapi({ description: "In millicores" }),
      gpu: ResourceTotalsSchema.openapi({ description: "In GPUs" }),
      memory: ResourceTotalsSchema.openapi({ description: "In bytes" }),
      storage: z.object({
        ephemeral: ResourceTotalsSchema.openapi({ description: "In bytes" }),
        persistent: ResourceTotalsSchema.openapi({ description: "In bytes" }),
        total: ResourceTotalsSchema.openapi({ description: "Ephemeral plus persistent, in bytes" })
      })
    })
    .openapi({ description: "Every quantity saturates at 2^53 - 1" })
});
export type NetworkCapacityResponse = z.infer<typeof NetworkCapacityResponseSchema>;
