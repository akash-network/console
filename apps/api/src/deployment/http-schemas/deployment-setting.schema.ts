import { z } from "@hono/zod-openapi";

import { isoDateTime } from "@src/core/lib/iso-date-time/iso-date-time";
import { consoleCloseReasonEnum, deploymentCloseReasonEnum, MAX_CLOSE_REASON_DETAILS_LENGTH } from "@src/deployment/model-schemas";
import { DseqSchema } from "@src/utils/schema";
import { MAX_RUNTIME_LIMIT_HOURS, MAX_RUNTIME_LIMIT_INCREMENT_HOURS } from "./runtime-limit";

const DeploymentSettingSchema = z.object({
  id: z.guid(),
  userId: z.string().nullable().openapi({
    description: "The member who filed the deployment, or null once a team organization's member who filed it has deleted their account"
  }),
  dseq: DseqSchema,
  sdl: z.string().nullable(),
  autoTopUpEnabled: z.boolean(),
  estimatedTopUpAmount: z.number(),
  topUpFrequencyMs: z.number(),
  runtimeLimitHours: z.number().int().nullable().openapi({
    description: "Runtime limit in hours chosen at deployment creation, or null for always-on funding"
  }),
  runtimeEndsAt: isoDateTime().nullable().openapi({
    description: "When the runtime limit is reached, anchored at lease start; null until the lease starts or when no limit is set"
  }),
  consoleCloseReason: z.enum(consoleCloseReasonEnum.enumValues).nullable().openapi({
    description:
      "Why Console closed the deployment on the owner's behalf: `runtime_limit_reached` (its runtime limit ran out), `trial_ended` (the trial it ran on ended), `provider_unreachable` (its provider stopped responding) or `no_lease` (it had no lease, and closing it returned its deposit). Null when Console did not close it."
  }),
  createdAt: isoDateTime(),
  updatedAt: isoDateTime()
});

export const DeploymentSettingResponseSchema = z.object({
  data: DeploymentSettingSchema
});

export const CreateDeploymentSettingRequestSchema = z.object({
  data: z.object({
    userId: z.guid().openapi({
      description: "User ID"
    }),
    dseq: DseqSchema.openapi({
      description: "Deployment sequence number"
    })
  })
});

export const UpdateDeploymentSettingRequestSchema = z.object({
  data: z.object({
    runtimeLimitHours: z
      .number()
      .int()
      .min(1)
      .max(MAX_RUNTIME_LIMIT_HOURS)
      .nullable()
      .optional()
      .openapi({
        description: `Runtime limit in hours, counted from lease start. On a deployment with no limit yet it may be at most ${MAX_RUNTIME_LIMIT_INCREMENT_HOURS}. Extending an existing limit must raise it by at most ${MAX_RUNTIME_LIMIT_INCREMENT_HOURS} hours per request; send the new total rather than the increment. Lowering a limit is not supported. Send null to remove the limit and return the deployment to always-on funding.`
      }),
    closeReason: z.enum(deploymentCloseReasonEnum.enumValues).optional().openapi({
      description: "Why the deployment was closed. Cannot be sent in the same request as runtimeLimitHours."
    }),
    closeReasonDetails: z.string().trim().max(MAX_CLOSE_REASON_DETAILS_LENGTH).optional().openapi({
      description: "Free-text details about why the deployment was closed. Cannot be sent in the same request as runtimeLimitHours."
    })
  })
});

export const FindDeploymentSettingParamsSchema = z.object({
  userId: z.guid().openapi({
    description: "User ID"
  }),
  dseq: DseqSchema.openapi({
    description: "Deployment sequence number"
  })
});

export const FindDeploymentSettingV2ParamsSchema = z.object({
  dseq: DseqSchema.openapi({
    description: "Deployment sequence number"
  })
});

export const FindDeploymentSettingV2QuerySchema = z.object({
  userId: z.guid().optional().openapi({
    description: "User ID. Defaults to the current authenticated user if not provided"
  })
});

export const CreateDeploymentSettingV2RequestSchema = z.object({
  data: z.object({
    dseq: DseqSchema.openapi({
      description: "Deployment sequence number"
    }),
    userId: z.guid().optional().openapi({
      description: "User ID. Defaults to the current authenticated user if not provided"
    })
  })
});

export type DeploymentSetting = z.infer<typeof DeploymentSettingSchema>;
export type DeploymentSettingResponse = z.infer<typeof DeploymentSettingResponseSchema>;
export type CreateDeploymentSettingRequest = z.infer<typeof CreateDeploymentSettingRequestSchema>;
export type UpdateDeploymentSettingRequest = z.infer<typeof UpdateDeploymentSettingRequestSchema>;
export type FindDeploymentSettingParams = z.infer<typeof FindDeploymentSettingParamsSchema>;
export type FindDeploymentSettingV2Params = z.infer<typeof FindDeploymentSettingV2ParamsSchema>;
export type FindDeploymentSettingV2Query = z.infer<typeof FindDeploymentSettingV2QuerySchema>;
export type CreateDeploymentSettingV2Request = z.infer<typeof CreateDeploymentSettingV2RequestSchema>;
