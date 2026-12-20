import { container } from "tsyringe";

import { NetworkCapacityController } from "@src/controllers/network-capacity/network-capacity.controller";
import { NetworkCapacityRequestSchema, NetworkCapacityResponseSchema } from "@src/http-schemas/network-capacity.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/lib/open-api-hono-handler/open-api-hono-handler";

export const networkCapacityRouter = new OpenApiHonoHandler();

const getNetworkCapacityRoute = createRoute({
  method: "get",
  path: "/v1/network-capacity",
  summary: "Sum the resources of every online provider",
  tags: ["Network"],
  security: [],
  request: {
    query: NetworkCapacityRequestSchema
  },
  responses: {
    200: {
      description: "Returns active, pending and available resources across online providers, counting each host once",
      content: {
        "application/json": {
          schema: NetworkCapacityResponseSchema
        }
      }
    },
    400: {
      description: "Invalid query parameters"
    }
  }
});

networkCapacityRouter.openapi(getNetworkCapacityRoute, async function routeGetNetworkCapacity(c) {
  return c.json(await container.resolve(NetworkCapacityController).getNetworkCapacity(c.req.valid("query")), 200);
});
