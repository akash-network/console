import { z } from "@hono/zod-openapi";

import { isoDateTime } from "@src/core/lib/iso-date-time/iso-date-time";
import { accountStatusEnum } from "@src/user/model-schemas/user/user.schema";

export const UserSchema = z.object({
  id: z.string(),
  userId: z.string(),
  username: z.string(),
  email: z.string(),
  emailVerified: z.boolean(),
  stripeCustomerId: z.string().optional().nullable(),
  bio: z.string().optional().nullable(),
  subscribedToNewsletter: z.boolean(),
  youtubeUsername: z.string().optional().nullable(),
  twitterUsername: z.string().optional().nullable(),
  githubUsername: z.string().optional().nullable(),
  onboardingSkippedAt: isoDateTime().nullable().optional(),
  fairUsePolicyAcceptedAt: isoDateTime().nullable().optional(),
  productUpdatesUnsubscribedAt: isoDateTime().nullable().optional(),
  getStartedDismissedAt: isoDateTime().nullable().optional(),
  agentSetupCopiedAt: isoDateTime().nullable().optional(),
  githubStarPromptedAt: isoDateTime().nullable().optional(),
  timezone: z.string().nullable().optional().openapi({ description: "IANA timezone the dates in the user's emails are shown in, UTC when unknown" })
});

export type UserSchema = z.infer<typeof UserSchema>;

export const CurrentUserSchema = UserSchema.extend({
  createdAt: isoDateTime().nullable(),
  accountStatus: z.enum(accountStatusEnum.enumValues),
  whatsNewSeenReleaseIds: z.array(z.string()).openapi({ description: "Ids of the What's New releases the user has seen, on any browser" }),
  accountStatusReason: z.string().nullable().openapi({ description: "Why the account is suspended or terminated, as written for the user; null while active" }),
  isTrialUnavailable: z.boolean().openapi({ description: "Whether a free trial is unavailable to this account, which can still deploy after adding funds" })
});

export type CurrentUserSchema = z.infer<typeof CurrentUserSchema>;

export const GetUserResponseOutputSchema = z.object({
  data: CurrentUserSchema.openapi({})
});

export type GetUserResponseOutput = z.infer<typeof GetUserResponseOutputSchema>;
