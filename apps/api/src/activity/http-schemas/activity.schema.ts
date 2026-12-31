import { z } from "@hono/zod-openapi";

import {
  activityInitiatorEnum,
  activityStatusEnum,
  activityTypeEnum,
  ALERT_ACTIVITY_TYPES,
  DEPLOYMENT_SERVICE_SETTINGS,
  SYSTEM_CLOSE_REASONS
} from "@src/activity/model-schemas";
import { isoDateTime } from "@src/core/lib/iso-date-time/iso-date-time";

export const MAX_ACTIVITY_PAGE_LIMIT = 100;
export const DEFAULT_ACTIVITY_PAGE_LIMIT = 20;
export const MAX_ACTIVITY_IDS_PER_REQUEST = 100;

const ActivityStatusSchema = z.enum(activityStatusEnum.enumValues).openapi({
  description: "`pending` while the action is still being confirmed, then `succeeded` or `failed`. `info` for an alert that fired, which has no outcome."
});

const ActivityTypeSchema = z.enum(activityTypeEnum.enumValues).openapi({
  description:
    "What the action was, which kind of alert fired (`wallet_balance_alert`, `deployment_closed_alert` or `deployment_reclaim_alert`), `gpu_request_update` when the team moved one of the user's GPU requests along, or `template_update` when staff or the publish checks decided something about a template the user's organization published."
});

const EnvNamesSchema = z.array(z.string());

const DeploymentServiceChangesSchema = z.object({
  service: z.string().openapi({ description: "The service the update changed." }),
  image: z.string().optional().openapi({ description: "The image the service now runs, when the update changed it." }),
  previousImage: z
    .string()
    .optional()
    .openapi({ description: "The image the service ran before, when the update changed it on a service that already had one." }),
  addedEnv: EnvNamesSchema.optional().openapi({ description: "Environment variables the update added, by name." }),
  changedEnv: EnvNamesSchema.optional().openapi({ description: "Environment variables the update gave a new value, by name." }),
  removedEnv: EnvNamesSchema.optional().openapi({ description: "Environment variables the update removed, by name." }),
  settings: z
    .array(z.enum(DEPLOYMENT_SERVICE_SETTINGS))
    .optional()
    .openapi({ description: "The other fields of the service the update changed, named as a patch names them." })
});

const DeploymentChangesSchema = z
  .object({
    name: z.object({ from: z.string().nullable(), to: z.string() }).optional().openapi({ description: "The deployment's name before and after." }),
    services: z.array(DeploymentServiceChangesSchema).optional()
  })
  .openapi({
    description:
      "What an update or a rename changed, on `deployment_update` and `deployment_rename`. Names variables and never their values. Absent on an update that only replaced secret values."
  });

export const ActivitySchema = z.object({
  id: z.guid(),
  type: ActivityTypeSchema,
  status: ActivityStatusSchema,
  initiator: z.enum(activityInitiatorEnum.enumValues).openapi({
    description: "Who started the action: `user` for the user's own request, `system` for a close Console made on the user's behalf or an alert that fired."
  }),
  meta: z.object({
    dseq: z.string().optional().openapi({ description: "The deployment the action or the alert was about." }),
    providers: z.array(z.string()).optional().openapi({ description: "The providers a lease was created with, each named once." }),
    batchId: z.string().optional().openapi({ description: "The bulk close the action was part of, as its request named it." }),
    manifestVersion: z.string().optional().openapi({ description: "The base64 manifest version an update saved." }),
    txHash: z.string().optional().openapi({ description: "Reference of a pending action whose outcome is still being confirmed." }),
    error: z.object({ code: z.string(), message: z.string() }).optional().openapi({ description: "Why a failed action did not go through." }),
    reason: z.enum(SYSTEM_CLOSE_REASONS).optional().openapi({
      description:
        "Why Console closed the deployment, on a close it made on the user's behalf: `runtime_limit_reached` (the runtime limit set for it ran out), `trial_ended` (the trial it ran on ended), `provider_unreachable` (its provider stopped responding) or `no_lease` (it had no lease, and closing it returned its deposit)."
    }),
    alertId: z.guid().optional().openapi({ description: "The alert that fired, on an alert." }),
    summary: z.string().optional().openapi({ description: "The alert's summary as the user wrote it, filled in for this firing, on an alert." }),
    organizationId: z.guid().optional().openapi({ description: "The organization the alert is filed in, on an alert set in one." }),
    changes: DeploymentChangesSchema.optional(),
    hardwareRequestId: z.guid().optional().openapi({ description: "The GPU request a `gpu_request_update` is about." }),
    hardwareRequestStatus: z.string().optional().openapi({ description: "The status the GPU request moved to, on a `gpu_request_update`." }),
    templateId: z.guid().optional().openapi({ description: "The template a `template_update` is about, absent on one about the publisher." })
  }),
  seenAt: isoDateTime().nullable().openapi({ description: "When the user first marked the activity seen." }),
  createdAt: isoDateTime(),
  updatedAt: isoDateTime()
});

export const ListActivitiesQuerySchema = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_ACTIVITY_PAGE_LIMIT)
    .default(DEFAULT_ACTIVITY_PAGE_LIMIT)
    .openapi({ description: `Activities per page, at most ${MAX_ACTIVITY_PAGE_LIMIT}.` }),
  cursor: z.string().optional().openapi({ description: "Where the page starts: the `nextCursor` of the page before it. Omit it for the newest activities." }),
  status: ActivityStatusSchema.optional(),
  type: ActivityTypeSchema.optional()
});

const UnseenCountSchema = z.number().int().openapi({ description: "Activities the user has not marked seen, whatever the filters." });

export const ListActivitiesResponseSchema = z.object({
  data: z.object({
    activities: z.array(ActivitySchema).openapi({ description: "Newest first." }),
    unseenCount: UnseenCountSchema,
    pagination: z.object({
      limit: z.number(),
      hasMore: z.boolean().openapi({ description: "Whether a further page exists." }),
      nextCursor: z.string().nullable().openapi({ description: "Pass it as `cursor` to read the next page. Null on the last page." })
    })
  })
});

export const GetActivityParamsSchema = z.object({
  id: z.guid().openapi({ description: "The activity's id, as a background action's request returned it." })
});

export const GetActivityResponseSchema = z.object({
  data: ActivitySchema
});

export const MarkActivitiesSeenResponseSchema = z.object({
  data: z.object({ unseenCount: UnseenCountSchema })
});

export const MarkActivitiesSeenRequestSchema = z.object({
  data: z.union([
    z.object({
      ids: z.array(z.guid()).min(1).max(MAX_ACTIVITY_IDS_PER_REQUEST).openapi({ description: "The activities to mark seen." })
    }),
    z.object({
      upTo: isoDateTime().openapi({ description: "Marks every activity created at or before this time." })
    })
  ])
});

export const CreateAlertActivityRequestSchema = z.object({
  userId: z.guid().openapi({ description: "The console user who set the alert, whose own feed gets the entry." }),
  organizationId: z
    .guid()
    .nullable()
    .openapi({ description: "The organization the alert is filed in, null for one set before organizations. Nothing is written once the user left it." }),
  projectId: z.guid().nullable().openapi({ description: "The project the alert is filed in, if any. Nothing is written once the user can no longer see it." }),
  type: z.enum(ALERT_ACTIVITY_TYPES),
  status: z.literal("info"),
  dedupeKey: z
    .string()
    .min(1)
    .openapi({ description: "Unique per user. When one of the user's entries already holds it, alert or deployment close, nothing is written." }),
  meta: z.object({
    alertId: z.guid(),
    summary: z.string().min(1),
    dseq: z.string().min(1).optional()
  })
});

export type ActivityResponse = z.infer<typeof ActivitySchema>;
export type CreateAlertActivityRequest = z.infer<typeof CreateAlertActivityRequestSchema>;
export type ListActivitiesQuery = z.infer<typeof ListActivitiesQuerySchema>;
export type ListActivitiesResponse = z.infer<typeof ListActivitiesResponseSchema>;
export type MarkActivitiesSeenResponse = z.infer<typeof MarkActivitiesSeenResponseSchema>;
export type MarkActivitiesSeenRequest = z.infer<typeof MarkActivitiesSeenRequestSchema>;
export type GetActivityResponse = z.infer<typeof GetActivityResponseSchema>;
