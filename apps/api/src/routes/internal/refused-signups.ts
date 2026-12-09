import { z } from "@hono/zod-openapi";
import { container } from "tsyringe";

import { createRoute } from "@src/core/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/core/services/open-api-hono-handler/open-api-hono-handler";
import { SECURITY_NONE } from "@src/core/services/openapi-docs/openapi-security";
import { requireInternalToken } from "@src/middlewares/internal-token/internal-token.middleware";
import { RefusedSignupService } from "@src/workload-abuse/services/refused-signup/refused-signup.service";

/** Intentionally permissive: the caller reports a refusal it already made, so whatever it holds must not come back as a validation error. */
const RefusedSignupRequestSchema = z.object({
  ip: z.string().nullish(),
  userAgent: z.string().nullish()
});

const route = createRoute({
  method: "post",
  path: "/auth/refused-signups",
  summary: "Remember the browser a sign-up was just refused in",
  operationId: "createRefusedSignup",
  security: SECURITY_NONE,
  hiddenInOpenApiDocs: true,
  middleware: [requireInternalToken],
  request: {
    body: {
      content: {
        "application/json": {
          schema: RefusedSignupRequestSchema
        }
      }
    }
  },
  responses: {
    204: {
      description: "The report was received"
    }
  }
});

export default new OpenApiHonoHandler().openapi(route, async function routePostCreateRefusedSignup(c) {
  const { ip, userAgent } = c.req.valid("json");
  await container.resolve(RefusedSignupService).remember({ ip, userAgent });

  c.header("Cache-Control", "no-store");

  return c.body(null, 204);
});
