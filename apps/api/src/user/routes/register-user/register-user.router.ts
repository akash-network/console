import { z } from "@hono/zod-openapi";
import { container } from "tsyringe";

import { createRoute } from "@src/core/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/core/services/open-api-hono-handler/open-api-hono-handler";
import { SECURITY_NONE } from "@src/core/services/openapi-docs/openapi-security";
import { UserController } from "@src/user/controllers/user/user.controller";
import { UserSchema } from "@src/user/schemas/user.schema";

const registerUserInputSchema = z.object({
  wantedUsername: z.string(),
  subscribedToNewsletter: z.boolean().optional(),
  timezone: z.string().optional().openapi({
    description: "The browser's IANA timezone, kept on the account until the user picks one in their profile. A value that names no zone is ignored.",
    example: "Europe/Paris"
  }),
  referralCode: z.string().max(64).optional()
});
export type RegisterUserInput = z.infer<typeof registerUserInputSchema>;

const registerUserResponseSchema = z.object({
  data: UserSchema,
  isNewUser: z.boolean()
});
export type RegisterUserResponse = z.infer<typeof registerUserResponseSchema>;

const route = createRoute({
  method: "post",
  path: "/v1/register-user",
  summary: "Registers a new user",
  tags: ["Users"],
  security: SECURITY_NONE,
  request: {
    body: {
      content: {
        "application/json": {
          schema: registerUserInputSchema
        }
      }
    }
  },
  responses: {
    200: {
      description: "Returns the registered user",
      content: {
        "application/json": {
          schema: registerUserResponseSchema
        }
      }
    }
  }
});
export const registerUserRouter = new OpenApiHonoHandler().openapi(route, async function registerUser(c) {
  const data = await container.resolve(UserController).registerUser(c.req.valid("json"));
  return c.json(data, 200);
});
