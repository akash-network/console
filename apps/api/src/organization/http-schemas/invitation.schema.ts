import { z } from "@hono/zod-openapi";

import { isoDateTime } from "@src/core/lib/iso-date-time/iso-date-time";
import { OrganizationSchema } from "@src/organization/http-schemas/organization.schema";
import { INVITATION_TOKEN_PATTERN } from "@src/organization/lib/invitation-token/invitation-token";
import { organizationInvitationStatusEnum } from "@src/organization/model-schemas/organization-invitation/organization-invitation.schema";
import { organizationRoleEnum } from "@src/organization/model-schemas/organization-member/organization-member.schema";

const InvitationTokenSchema = z
  .string()
  .regex(INVITATION_TOKEN_PATTERN, "Not an invitation token")
  .openapi({ description: "The token from the invitation link." });

export const PreviewInvitationRequestSchema = z.object({
  data: z.object({
    token: InvitationTokenSchema
  })
});

export const InvitationPreviewResponseSchema = z.object({
  data: z.object({
    organizationId: z.guid().openapi({ description: "The organization the invitation joins, the same id it has once the invitee is a member." }),
    organizationName: z.string(),
    inviterName: z.string().nullable(),
    role: z.enum(organizationRoleEnum.enumValues),
    email: z.string().openapi({ description: "The address the invitation was sent to." }),
    status: z.enum([...organizationInvitationStatusEnum.enumValues, "expired"]),
    expiresAt: isoDateTime()
  })
});

export const AcceptInvitationRequestSchema = z.object({
  data: z.object({
    token: InvitationTokenSchema,
    confirmEmailMismatch: z
      .boolean()
      .optional()
      .openapi({ description: "Join even though the invitation was sent to an address that is not the caller's verified email." })
  })
});

export const AcceptInvitationResponseSchema = z.object({
  data: OrganizationSchema
});

export const ReceivedInvitationSchema = z.object({
  id: z.guid(),
  organizationId: z.guid(),
  organizationName: z.string(),
  inviterName: z.string().nullable(),
  role: z.enum(organizationRoleEnum.enumValues),
  createdAt: isoDateTime(),
  expiresAt: isoDateTime()
});

export const ListReceivedInvitationsResponseSchema = z.object({
  data: z.array(ReceivedInvitationSchema).openapi({ description: "Newest first." })
});

export const ReceivedInvitationParamsSchema = z.object({
  id: z.guid()
});

export type PreviewInvitationRequest = z.infer<typeof PreviewInvitationRequestSchema>;
export type InvitationPreviewResponse = z.infer<typeof InvitationPreviewResponseSchema>;
export type AcceptInvitationRequest = z.infer<typeof AcceptInvitationRequestSchema>;
export type AcceptInvitationResponse = z.infer<typeof AcceptInvitationResponseSchema>;
export type ListReceivedInvitationsResponse = z.infer<typeof ListReceivedInvitationsResponseSchema>;
