import { container } from "tsyringe";

import { createRoute } from "@src/core/lib/create-route/create-route";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { OpenApiHonoHandler } from "@src/core/services/open-api-hono-handler/open-api-hono-handler";
import { SECURITY_BEARER_OR_API_KEY } from "@src/core/services/openapi-docs/openapi-security";
import { DeploymentFailoverController } from "@src/failover/controllers/deployment-failover/deployment-failover.controller";
import {
  DeploymentFailoverMovesResponseSchema,
  DeploymentFailoverParamsSchema,
  DeploymentFailoverResponseSchema,
  MoveDeploymentWithoutDataRequestSchema,
  UpdateDeploymentFailoverRequestSchema
} from "@src/failover/http-schemas/deployment-failover.schema";

export const deploymentFailoverRouter = new OpenApiHonoHandler();

const TAGS = ["Deployment Failover"];

const getDeploymentFailoverRoute = createRoute({
  method: "get",
  // eslint-disable-next-line akash/operation-id-format
  operationId: "getDeploymentFailover",
  path: "/v1/deployments/{dseq}/failover",
  summary: "Read whether Console moves a deployment when its provider is lost",
  tags: TAGS,
  security: SECURITY_BEARER_OR_API_KEY,
  featureFlag: FeatureFlags.DEPLOYMENT_FAILOVER,
  request: { params: DeploymentFailoverParamsSchema },
  responses: {
    200: { description: "The deployment's failover", content: { "application/json": { schema: DeploymentFailoverResponseSchema } } },
    401: { description: "Unauthorized" },
    404: { description: "Deployment not found" }
  }
});

deploymentFailoverRouter.openapi(getDeploymentFailoverRoute, async function routeGetDeploymentFailover(c) {
  return c.json(await container.resolve(DeploymentFailoverController).get(c.req.valid("param").dseq), 200);
});

const updateDeploymentFailoverRoute = createRoute({
  method: "put",
  operationId: "updateDeploymentFailover",
  path: "/v1/deployments/{dseq}/failover",
  summary: "Turn a deployment's failover on or off",
  description:
    "When it is on and the provider closes the lease or stays offline, Console moves the deployment to the nearest suitable provider for up to 25% more than its current price. The app restarts and stored data does not move.",
  tags: TAGS,
  security: SECURITY_BEARER_OR_API_KEY,
  featureFlag: FeatureFlags.DEPLOYMENT_FAILOVER,
  request: {
    params: DeploymentFailoverParamsSchema,
    body: { required: true, content: { "application/json": { schema: UpdateDeploymentFailoverRequestSchema } } }
  },
  responses: {
    200: { description: "The deployment's failover", content: { "application/json": { schema: DeploymentFailoverResponseSchema } } },
    401: { description: "Unauthorized" },
    402: { description: "The account is still on its trial" },
    404: { description: "Deployment not found" },
    409: { description: "The deployment can't be moved to another provider" }
  }
});

deploymentFailoverRouter.openapi(updateDeploymentFailoverRoute, async function routeUpdateDeploymentFailover(c) {
  return c.json(await container.resolve(DeploymentFailoverController).update(c.req.valid("param").dseq, c.req.valid("json").data), 200);
});

const listDeploymentFailoverMovesRoute = createRoute({
  method: "get",
  operationId: "listDeploymentFailoverMoves",
  path: "/v1/deployments/{dseq}/failover/moves",
  summary: "List a deployment's moves between providers",
  tags: TAGS,
  security: SECURITY_BEARER_OR_API_KEY,
  featureFlag: FeatureFlags.DEPLOYMENT_FAILOVER,
  request: { params: DeploymentFailoverParamsSchema },
  responses: {
    200: { description: "The deployment's moves", content: { "application/json": { schema: DeploymentFailoverMovesResponseSchema } } },
    401: { description: "Unauthorized" },
    404: { description: "Deployment not found" }
  }
});

deploymentFailoverRouter.openapi(listDeploymentFailoverMovesRoute, async function routeListDeploymentFailoverMoves(c) {
  return c.json(await container.resolve(DeploymentFailoverController).listMoves(c.req.valid("param").dseq), 200);
});

const createDeploymentFailoverMoveRoute = createRoute({
  method: "post",
  operationId: "createDeploymentFailoverMove",
  path: "/v1/deployments/{dseq}/failover/moves",
  summary: "Move a deployment off its offline provider without its data",
  description: "For a deployment left on an offline provider because it stores data there. What it stored is left behind for good.",
  tags: TAGS,
  security: SECURITY_BEARER_OR_API_KEY,
  featureFlag: FeatureFlags.DEPLOYMENT_FAILOVER,
  request: {
    params: DeploymentFailoverParamsSchema,
    body: { required: true, content: { "application/json": { schema: MoveDeploymentWithoutDataRequestSchema } } }
  },
  responses: {
    202: { description: "The move has started", content: { "application/json": { schema: DeploymentFailoverMovesResponseSchema } } },
    401: { description: "Unauthorized" },
    402: { description: "The account is still on its trial" },
    404: { description: "Deployment not found" },
    409: { description: "The deployment isn't held back by its data, or no other provider could run it" }
  }
});

deploymentFailoverRouter.openapi(createDeploymentFailoverMoveRoute, async function routeCreateDeploymentFailoverMove(c) {
  return c.json(await container.resolve(DeploymentFailoverController).moveWithoutData(c.req.valid("param").dseq), 202);
});
