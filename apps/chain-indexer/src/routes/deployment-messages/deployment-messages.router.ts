import createError from "http-errors";
import { container } from "tsyringe";

import {
  ListDeploymentMessagesParamsSchema,
  ListDeploymentMessagesQuerySchema,
  ListDeploymentMessagesResponseSchema
} from "@src/http-schemas/deployment-messages.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { DeploymentMessagesService } from "@src/services/deployment-messages/deployment-messages.service";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

export const deploymentMessagesRouter = new OpenApiHonoHandler();

const listDeploymentMessagesRoute = createRoute({
  method: "get",
  path: "/v1/deployments/{owner}/{dseq}/messages",
  operationId: "listDeploymentMessages",
  summary: "List the messages that created, funded, leased, settled or closed a deployment",
  tags: ["Deployments"],
  request: {
    params: ListDeploymentMessagesParamsSchema,
    query: ListDeploymentMessagesQuerySchema
  },
  responses: {
    200: {
      description: "A page of the deployment's messages, newest first, and the cursor of the next page",
      content: {
        "application/json": {
          schema: ListDeploymentMessagesResponseSchema
        }
      }
    },
    404: {
      description: "No indexed deployment has that owner and dseq"
    }
  }
});

deploymentMessagesRouter.openapi(listDeploymentMessagesRoute, async function routeListDeploymentMessages(c) {
  const { owner, dseq } = c.req.valid("param");
  const page = await container.resolve(DeploymentMessagesService).list(owner, dseq, c.req.valid("query"));
  if (!page) {
    throw createError(404, "Deployment not found");
  }
  return c.json({ data: page }, 200);
});
