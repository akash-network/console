import { z } from "@hono/zod-openapi";

import { FAILOVER_OUTCOMES, FAILOVER_REASONS, FAILOVER_STATUSES } from "@src/failover/model-schemas";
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

const DomainAfterMoveSchema = z.object({
  domain: z.string(),
  toHost: z.string().nullable().openapi({ description: "The deployment's new host, once known" }),
  state: z.enum(["pending", "updated", "manual"]).openapi({
    description: "`updated` was pointed at the new host by Console, `manual` is left to its owner, and `pending` waits for the app to run"
  })
});

const FailoverMoveSchema = z.object({
  id: z.string(),
  gseq: z.number(),
  reason: z.enum(FAILOVER_REASONS),
  status: z.enum(FAILOVER_STATUSES),
  outcome: z.enum(FAILOVER_OUTCOMES).nullable().openapi({ description: "Why the move was called off or failed" }),
  fromProvider: z.string(),
  toProvider: z.string().nullable(),
  startedAt: z.string().datetime(),
  finishedAt: z.string().datetime().nullable(),
  domains: z.array(DomainAfterMoveSchema)
});

export const MoveDeploymentWithoutDataRequestSchema = z.object({
  data: z.object({
    acceptsDataLoss: z.literal(true).openapi({ description: "Confirms that what the app stored on its current provider is left behind for good" })
  })
});

export const DeploymentFailoverMovesResponseSchema = z.object({
  data: z.object({
    canMoveWithoutData: z.boolean().openapi({
      description: "Whether the deployment stays on an offline provider only because its data is stored there, so its owner may move it without the data"
    }),
    moves: z.array(FailoverMoveSchema).openapi({ description: "The latest moves, newest first" })
  })
});

export const DeploymentFailoverResponseSchema = z.object({
  data: z.object({
    isEnabled: z.boolean(),
    storesData: z.boolean().openapi({
      description:
        "Whether the app keeps data on its provider, which a move leaves behind. Such an app is only moved off an offline provider when its owner asks."
    }),
    domains: z.array(z.object({ domain: z.string(), isUpdatedByConsole: z.boolean() })).openapi({
      description:
        "The app's own domains. `isUpdatedByConsole` says the connected Cloudflare account manages the domain; a move still leaves its record alone unless it is a CNAME pointing at the provider the app left."
    }),
    eligibility: z.enum(FAILOVER_ELIGIBILITIES).openapi({
      description:
        "Whether failover can be turned on: `eligible`, or why not. `trial` needs credits first, `reservation` is tied to one provider, `closed` is no longer running, and `no_definition` was not recorded by Console, which then has nothing to send another provider."
    })
  })
});

export type UpdateDeploymentFailoverRequest = z.infer<typeof UpdateDeploymentFailoverRequestSchema>;
export type DeploymentFailoverResponse = z.infer<typeof DeploymentFailoverResponseSchema>;
export type DeploymentFailoverMovesResponse = z.infer<typeof DeploymentFailoverMovesResponseSchema>;
