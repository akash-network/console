import { container } from "tsyringe";

import { ProviderStateController } from "@src/controllers/provider-state/provider-state.controller";
import { ProviderParamsSchema } from "@src/http-schemas/provider.schema";
import { ProviderStateSchema, ProviderStatesRequestSchema, ProviderStatesResponseSchema } from "@src/http-schemas/provider-state.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/lib/open-api-hono-handler/open-api-hono-handler";

export const providerStateRouter = new OpenApiHonoHandler();

const listProviderStatesRoute = createRoute({
  method: "get",
  path: "/v1/providers",
  summary: "List the current state of every tracked provider",
  tags: ["Providers"],
  security: [],
  request: {
    query: ProviderStatesRequestSchema
  },
  responses: {
    200: {
      description: "Returns each provider's liveness, versions, location, resource stats and nodes",
      content: {
        "application/json": {
          schema: ProviderStatesResponseSchema
        }
      }
    },
    400: {
      description: "Invalid query parameters"
    }
  }
});

providerStateRouter.openapi(listProviderStatesRoute, async function routeListProviderStates(c) {
  return c.json(await container.resolve(ProviderStateController).listProviderStates(c.req.valid("query")), 200);
});

const getProviderStateRoute = createRoute({
  method: "get",
  path: "/v1/providers/{owner}/inventory",
  summary: "Get the current state of one provider",
  tags: ["Providers"],
  security: [],
  request: {
    params: ProviderParamsSchema
  },
  responses: {
    200: {
      description: "Returns the provider's liveness, versions, location, resource stats and nodes",
      content: {
        "application/json": {
          schema: ProviderStateSchema
        }
      }
    },
    404: {
      description: "The provider is not in the inventory"
    }
  }
});

providerStateRouter.openapi(getProviderStateRoute, async function routeGetProviderState(c) {
  const { owner } = c.req.valid("param");
  return c.json(await container.resolve(ProviderStateController).getProviderState(owner), 200);
});
