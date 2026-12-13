import { z } from "@hono/zod-openapi";
import { container } from "tsyringe";

import { AuthController } from "@src/auth/controllers/auth/auth.controller";
import { createRoute } from "@src/core/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/core/services/open-api-hono-handler/open-api-hono-handler";
import { SECURITY_NONE } from "@src/core/services/openapi-docs/openapi-security";

const signupInputSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  captchaToken: z.string().optional()
});

export type SignupInput = z.infer<typeof signupInputSchema>;

const route = createRoute({
  method: "post",
  path: "/v1/auth/signup",
  summary: "Creates a new user without sending a verification email",
  tags: ["Auth"],
  security: SECURITY_NONE,
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: signupInputSchema
        }
      }
    }
  },
  responses: {
    204: {
      description: "User created successfully"
    },
    400: { description: "The captcha, email or password was rejected" },
    422: { description: "Account could not be created" },
    429: { description: "Too many attempts" },
    502: { description: "Account creation is temporarily unavailable" }
  }
});

export const signupRouter = new OpenApiHonoHandler();

signupRouter.openapi(route, async function signup(c) {
  await container
    .resolve(AuthController)
    .signup(
      c.req.valid("json"),
      { remoteIp: c.var.clientInfo?.ip, testingClientToken: c.req.header("x-testing-client-token") },
      { ip: c.var.clientInfo?.ip, userAgent: c.var.clientInfo?.userAgent }
    );
  return c.body(null, 204);
});
