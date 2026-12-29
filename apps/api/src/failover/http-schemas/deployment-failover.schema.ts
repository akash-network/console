import { z } from "@hono/zod-openapi";

import { DseqSchema } from "@src/utils/schema";

export const FAILOVER_ELIGIBILITIES = ["eligible", "trial", "reservation", "closed", "no_definition"] as const;

export type FailoverEligibility = (typeof FAILOVER_ELIGIBILITIES)[number];

export const DeploymentFailoverParamsSchema = z.object({
  dseq: DseqSchema.openapi({ description: "Deployment sequence number" })
});

export const UpdateDeploymentFailoverRequestSchema = z.object({
  data: z.object({
    isEnabled: z.boolean().openapi({
      description: "Whether Console may move the deployment to another provider when its provider closes the lease or stays offline"
    })
  })
});

export const DeploymentFailoverResponseSchema = z.object({
  data: z.object({
    isEnabled: z.boolean(),
    eligibility: z.enum(FAILOVER_ELIGIBILITIES).openapi({
      description:
        "Whether failover can be turned on: `eligible`, or why not. `trial` needs credits first, `reservation` is tied to one provider, `closed` is no longer running, and `no_definition` was not recorded by Console, which then has nothing to send another provider."
    })
  })
});

export type UpdateDeploymentFailoverRequest = z.infer<typeof UpdateDeploymentFailoverRequestSchema>;
export type DeploymentFailoverResponse = z.infer<typeof DeploymentFailoverResponseSchema>;
