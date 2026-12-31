import { container } from "tsyringe";

import { GpuNodesController } from "@src/controllers/gpu-nodes/gpu-nodes.controller";
import { GpuNodesRequestSchema, GpuNodesResponseSchema } from "@src/http-schemas/gpu-nodes.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/lib/open-api-hono-handler/open-api-hono-handler";

export const gpuNodesRouter = new OpenApiHonoHandler();

const getGpuNodesRoute = createRoute({
  method: "get",
  path: "/v1/gpu-nodes",
  summary: "List every node with GPUs on online providers",
  tags: ["GPU Supply"],
  security: [],
  request: {
    query: GpuNodesRequestSchema
  },
  responses: {
    200: {
      description: "Returns each GPU node with its allocation and devices",
      content: {
        "application/json": {
          schema: GpuNodesResponseSchema
        }
      }
    },
    400: {
      description: "Invalid query parameters"
    }
  }
});

gpuNodesRouter.openapi(getGpuNodesRoute, async function routeGetGpuNodes(c) {
  return c.json(await container.resolve(GpuNodesController).getGpuNodes(c.req.valid("query")), 200);
});
