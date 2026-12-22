import { container } from "tsyringe";

import { ProviderUptimeController } from "@src/controllers/provider-uptime/provider-uptime.controller";
import { ProviderUptimeDetailResponseSchema, ProviderUptimeListResponseSchema, ProviderUptimeParamsSchema } from "@src/http-schemas/provider-uptime.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/lib/open-api-hono-handler/open-api-hono-handler";

export const providerUptimeRouter = new OpenApiHonoHandler();

const listProviderUptimeRoute = createRoute({
  method: "get",
  path: "/v1/provider-uptime",
  summary: "List the 24-hour, 7-day and 30-day uptime of every tracked provider",
  tags: ["Provider Uptime"],
  security: [],
  responses: {
    200: {
      description: "Returns the uptime of every provider in the inventory",
      content: {
        "application/json": {
          schema: ProviderUptimeListResponseSchema
        }
      }
    }
  }
});

const getProviderUptimeRoute = createRoute({
  method: "get",
  path: "/v1/providers/{owner}/uptime",
  summary: "Get one provider's uptime and its last 24 hours in 15-minute steps",
  tags: ["Provider Uptime"],
  security: [],
  request: {
    params: ProviderUptimeParamsSchema
  },
  responses: {
    200: {
      description: "Returns the provider's uptime and 24-hour timeline",
      content: {
        "application/json": {
          schema: ProviderUptimeDetailResponseSchema
        }
      }
    },
    404: {
      description: "The provider is not in the inventory"
    }
  }
});

providerUptimeRouter.openapi(listProviderUptimeRoute, async function routeListProviderUptime(c) {
  return c.json(await container.resolve(ProviderUptimeController).listUptimes(), 200);
});

providerUptimeRouter.openapi(getProviderUptimeRoute, async function routeGetProviderUptime(c) {
  const { owner } = c.req.valid("param");
  return c.json(await container.resolve(ProviderUptimeController).getUptime(owner), 200);
});
