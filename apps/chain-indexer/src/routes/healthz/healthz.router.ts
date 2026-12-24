import { container } from "tsyringe";

import { HealthzResponseSchema, HealthzStalledResponseSchema } from "@src/http-schemas/healthz.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { SyncLiveness } from "@src/pipeline/sync-liveness";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

export const healthzRouter = new OpenApiHonoHandler();

const healthzRoute = createRoute({
  method: "get",
  path: "/v1/healthz",
  summary: "Health check",
  tags: ["Healthz"],
  responses: {
    200: {
      description: "Returns ok",
      content: {
        "application/json": {
          schema: HealthzResponseSchema
        }
      }
    },
    503: {
      description: "The sync role has neither committed a block nor confirmed it is at the chain tip within SYNC_LIVENESS_WINDOW_MS",
      content: {
        "application/json": {
          schema: HealthzStalledResponseSchema
        }
      }
    }
  }
});

healthzRouter.openapi(healthzRoute, async function routeGetHealthz(c) {
  const liveness = container.resolve(SyncLiveness).check();
  if (!liveness.healthy) {
    return c.json(
      {
        data: {
          status: "stalled" as const,
          lastProgressAt: liveness.lastProgressAt.toISOString(),
          stalledForSeconds: Math.floor(liveness.stalledForMs / 1_000)
        }
      },
      503
    );
  }
  return c.json({ data: { status: "ok" as const } }, 200);
});
