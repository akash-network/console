import createError from "http-errors";
import { container } from "tsyringe";

import {
  GetDeploymentDepositsTipResponseSchema,
  ListDeploymentDepositsQuerySchema,
  ListDeploymentDepositsResponseSchema
} from "@src/http-schemas/deployment-deposits.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { DeploymentDepositsService } from "@src/services/deployment-deposits/deployment-deposits.service";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

export const deploymentDepositsRouter = new OpenApiHonoHandler();

const listDeploymentDepositsRoute = createRoute({
  method: "get",
  path: "/v1/deployment-deposits",
  operationId: "listDeploymentDeposits",
  summary: "List what owners deposited into their deployments in a window of block time",
  tags: ["Deployments"],
  request: {
    query: ListDeploymentDepositsQuerySchema
  },
  responses: {
    200: {
      description: "A page of top-ups and creates' own deposits, oldest first",
      content: {
        "application/json": {
          schema: ListDeploymentDepositsResponseSchema
        }
      }
    }
  }
});

deploymentDepositsRouter.openapi(listDeploymentDepositsRoute, async function routeListDeploymentDeposits(c) {
  const { from, to, ...filter } = c.req.valid("query");
  const page = await container.resolve(DeploymentDepositsService).list({ ...filter, from: new Date(from), to: new Date(to) });
  return c.json({ data: page }, 200);
});

const getDeploymentDepositsTipRoute = createRoute({
  method: "get",
  path: "/v1/deployment-deposits/tip",
  // eslint-disable-next-line akash/operation-id-format
  operationId: "getDeploymentDepositsTip",
  summary: "Get the newest block whose deposits are indexed",
  tags: ["Deployments"],
  responses: {
    200: {
      description: "The block a deposit missing from the list has to be older than to count as absent",
      content: {
        "application/json": {
          schema: GetDeploymentDepositsTipResponseSchema
        }
      }
    },
    404: { description: "No block is indexed yet" }
  }
});

deploymentDepositsRouter.openapi(getDeploymentDepositsTipRoute, async function routeGetDeploymentDepositsTip(c) {
  const tip = await container.resolve(DeploymentDepositsService).findTip();
  if (!tip) {
    throw createError(404, "No block is indexed yet");
  }
  return c.json({ data: tip }, 200);
});
