import { container } from "tsyringe";

import { ListGpuDeploymentBidsQuerySchema, ListGpuDeploymentBidsResponseSchema } from "@src/http-schemas/gpu-deployment-bids.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { GpuDeploymentBidsService } from "@src/services/gpu-deployment-bids/gpu-deployment-bids.service";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

export const gpuDeploymentBidsRouter = new OpenApiHonoHandler();

const listGpuDeploymentBidsRoute = createRoute({
  method: "get",
  path: "/v1/gpu-deployment-bids",
  operationId: "listGpuDeploymentBids",
  summary: "List the single-gpu deployments created from a block on, with the bids placed on them",
  tags: ["Deployments"],
  request: {
    query: ListGpuDeploymentBidsQuerySchema
  },
  responses: {
    200: {
      description: "A page of deployments, oldest first",
      content: {
        "application/json": {
          schema: ListGpuDeploymentBidsResponseSchema
        }
      }
    }
  }
});

gpuDeploymentBidsRouter.openapi(listGpuDeploymentBidsRoute, async function routeListGpuDeploymentBids(c) {
  return c.json({ data: await container.resolve(GpuDeploymentBidsService).list(c.req.valid("query")) }, 200);
});
