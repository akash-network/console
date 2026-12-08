import { z } from "@hono/zod-openapi";
import { container } from "tsyringe";

import { createRoute } from "@src/core/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/core/services/open-api-hono-handler/open-api-hono-handler";
import { SECURITY_BEARER_OR_API_KEY, SECURITY_NONE } from "@src/core/services/openapi-docs/openapi-security";
import { UserController } from "@src/user/controllers/user/user.controller";
import { toIanaTimeZone } from "@src/utils/date/date";

export const userSettingsRouter = new OpenApiHonoHandler();

const pickedTimeZoneSchema = z
  .string()
  .transform((timeZone, context) => {
    const ianaTimeZone = toIanaTimeZone(timeZone);
    if (ianaTimeZone) return ianaTimeZone;

    context.addIssue({ code: z.ZodIssueCode.custom, message: "Timezone must be an IANA name such as Europe/Paris" });
    return z.NEVER;
  })
  .openapi({ type: "string", description: "IANA timezone the user picked for the dates in their emails", example: "Europe/Paris" });

const getUserByUsernameRoute = createRoute({
  method: "get",
  path: "/v1/user/byUsername/{username}",
  summary: "Get user by username",
  tags: ["Users"],
  security: SECURITY_NONE,
  request: {
    params: z.object({
      username: z.string()
    })
  },
  responses: {
    200: {
      description: "Returns user profile",
      content: {
        "application/json": {
          schema: z.object({
            username: z.string(),
            bio: z.string().nullable()
          })
        }
      }
    },
    404: {
      description: "User not found"
    }
  }
});

userSettingsRouter.openapi(getUserByUsernameRoute, async function getUserByUsername(c) {
  const { username } = c.req.valid("param");
  const user = await container.resolve(UserController).getUserByUsername(username);
  return c.json(user, 200);
});

const updateSettingsRoute = createRoute({
  method: "put",
  path: "/v1/user/updateSettings",
  summary: "Update user settings",
  tags: ["Users"],
  security: SECURITY_BEARER_OR_API_KEY,
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            username: z.string().regex(/^[a-zA-Z0-9_-]+$/, "Username can only contain letters, numbers, dashes and underscores"),
            subscribedToNewsletter: z.boolean().optional(),
            bio: z.string().max(5000).nullable().optional(),
            youtubeUsername: z.string().max(200).nullable().optional(),
            twitterUsername: z.string().max(200).nullable().optional(),
            githubUsername: z.string().max(200).nullable().optional(),
            subscribedToProductUpdates: z.boolean().optional(),
            timezone: pickedTimeZoneSchema.optional()
          })
        }
      }
    }
  },
  responses: {
    200: {
      description: "Settings updated successfully"
    },
    400: {
      description: "Invalid input"
    },
    401: {
      description: "Unauthorized"
    }
  }
});

userSettingsRouter.openapi(updateSettingsRoute, async function updateSettings(c) {
  const data = c.req.valid("json");
  await container.resolve(UserController).updateSettings(data);
  return c.body(null, 204);
});

const checkUsernameAvailabilityRoute = createRoute({
  method: "get",
  path: "/v1/user/checkUsernameAvailability/{username}",
  summary: "Check if username is available",
  tags: ["Users"],
  security: SECURITY_NONE,
  request: {
    params: z.object({
      username: z.string()
    })
  },
  responses: {
    200: {
      description: "Returns username availability",
      content: {
        "application/json": {
          schema: z.object({
            isAvailable: z.boolean()
          })
        }
      }
    }
  }
});

userSettingsRouter.openapi(checkUsernameAvailabilityRoute, async function checkUsernameAvailability(c) {
  const { username } = c.req.valid("param");
  const result = await container.resolve(UserController).checkUsernameAvailable(username);
  return c.json(result, 200);
});

const subscribeToNewsletterRoute = createRoute({
  method: "post",
  path: "/v1/user/subscribeToNewsletter",
  summary: "Subscribe to newsletter",
  tags: ["Users"],
  security: SECURITY_BEARER_OR_API_KEY,
  responses: {
    200: {
      description: "Subscribed successfully"
    },
    401: {
      description: "Unauthorized"
    }
  }
});

userSettingsRouter.openapi(subscribeToNewsletterRoute, async function subscribeToNewsletter(c) {
  await container.resolve(UserController).subscribeToNewsletter();
  return c.body(null, 204);
});

const skipOnboardingRoute = createRoute({
  method: "post",
  path: "/v1/user/skipOnboarding",
  summary: "Skip onboarding",
  tags: ["Users"],
  security: SECURITY_BEARER_OR_API_KEY,
  responses: {
    204: {
      description: "Onboarding skipped"
    },
    401: {
      description: "Unauthorized"
    }
  }
});

userSettingsRouter.openapi(skipOnboardingRoute, async function skipOnboarding(c) {
  await container.resolve(UserController).skipOnboarding();
  return c.body(null, 204);
});

const acceptFairUsePolicyRoute = createRoute({
  method: "post",
  path: "/v1/user/acceptFairUsePolicy",
  operationId: "acceptFairUsePolicy",
  summary: "Accept the Fair Use Policy",
  tags: ["Users"],
  security: SECURITY_BEARER_OR_API_KEY,
  responses: {
    204: {
      description: "Fair Use Policy accepted"
    },
    401: {
      description: "Unauthorized"
    }
  }
});

userSettingsRouter.openapi(acceptFairUsePolicyRoute, async function acceptFairUsePolicy(c) {
  await container.resolve(UserController).acceptFairUsePolicy();
  return c.body(null, 204);
});

const markGetStartedDismissedRoute = createRoute({
  method: "post",
  path: "/v1/user/markGetStartedDismissed",
  operationId: "markGetStartedDismissed",
  summary: "Dismiss the Get started checklist",
  tags: ["Users"],
  security: SECURITY_BEARER_OR_API_KEY,
  responses: {
    204: {
      description: "Get started checklist dismissed"
    },
    401: {
      description: "Unauthorized"
    }
  }
});

userSettingsRouter.openapi(markGetStartedDismissedRoute, async function markGetStartedDismissed(c) {
  await container.resolve(UserController).markGetStartedDismissed();
  return c.body(null, 204);
});

const markAgentSetupCopiedRoute = createRoute({
  method: "post",
  path: "/v1/user/markAgentSetupCopied",
  operationId: "markAgentSetupCopied",
  summary: "Record that the user copied the agent setup",
  tags: ["Users"],
  security: SECURITY_BEARER_OR_API_KEY,
  responses: {
    204: {
      description: "Agent setup copy recorded"
    },
    401: {
      description: "Unauthorized"
    }
  }
});

userSettingsRouter.openapi(markAgentSetupCopiedRoute, async function markAgentSetupCopied(c) {
  await container.resolve(UserController).markAgentSetupCopied();
  return c.body(null, 204);
});

const markGithubStarPromptedRoute = createRoute({
  method: "post",
  path: "/v1/user/markGithubStarPrompted",
  operationId: "markGithubStarPrompted",
  summary: "Record that the user answered the prompt to star the Console repository",
  tags: ["Users"],
  security: SECURITY_BEARER_OR_API_KEY,
  responses: {
    204: {
      description: "Prompt answer recorded"
    },
    401: {
      description: "Unauthorized"
    }
  }
});

userSettingsRouter.openapi(markGithubStarPromptedRoute, async function markGithubStarPrompted(c) {
  await container.resolve(UserController).markGithubStarPrompted();
  return c.body(null, 204);
});

const markWhatsNewReleasesSeenRoute = createRoute({
  method: "post",
  path: "/v1/user/markWhatsNewReleasesSeen",
  operationId: "markWhatsNewReleasesSeen",
  summary: "Record the What's New releases the user has seen",
  tags: ["Users"],
  security: SECURITY_BEARER_OR_API_KEY,
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            releaseIds: z
              .array(z.string().regex(/^[a-z0-9-]{1,64}$/, "Release ids are 1 to 64 lowercase letters, digits or dashes"))
              .min(1)
              .max(20)
              .openapi({ description: "What's New release ids to add to the ones the user has seen", example: ["sidekick"] })
          })
        }
      }
    }
  },
  responses: {
    204: {
      description: "Releases recorded as seen, or the whole batch ignored when it would take the stored ids past 200"
    },
    400: {
      description: "Invalid input"
    },
    401: {
      description: "Unauthorized"
    }
  }
});

userSettingsRouter.openapi(markWhatsNewReleasesSeenRoute, async function markWhatsNewReleasesSeen(c) {
  const { releaseIds } = c.req.valid("json");
  await container.resolve(UserController).markWhatsNewReleasesSeen(releaseIds);
  return c.body(null, 204);
});
