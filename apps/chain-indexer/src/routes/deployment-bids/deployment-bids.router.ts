import createError from "http-errors";
import { container } from "tsyringe";

import { ListDeploymentBidsQuerySchema, ListDeploymentBidsResponseSchema } from "@src/http-schemas/deployment-bids.schema";
import { ListDeploymentMessagesParamsSchema } from "@src/http-schemas/deployment-messages.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { DeploymentBidsService } from "@src/services/deployment-bids/deployment-bids.service";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

export const deploymentBidsRouter = new OpenApiHonoHandler();

const listDeploymentBidsRoute = createRoute({
  method: "get",
  path: "/v1/deployments/{owner}/{dseq}/bids",
  operationId: "listDeploymentBids",
  summary: "List every bid placed on a deployment's orders, losing and closed bids included",
  tags: ["Deployments"],
  request: {
    params: ListDeploymentMessagesParamsSchema,
    query: ListDeploymentBidsQuerySchema
  },
  responses: {
    200: {
      description: "A page of the deployment's bids by group, order and provider, and the cursor of the next page",
      content: {
        "application/json": {
          schema: ListDeploymentBidsResponseSchema
        }
      }
    },
    404: {
      description: "No indexed deployment has that owner and dseq"
    }
  }
});

deploymentBidsRouter.openapi(listDeploymentBidsRoute, async function routeListDeploymentBids(c) {
  const { owner, dseq } = c.req.valid("param");
  const page = await container.resolve(DeploymentBidsService).list(owner, dseq, c.req.valid("query"));
  if (!page) {
    throw createError(404, "Deployment not found");
  }
  return c.json({ data: page }, 200);
});
