import { container } from "tsyringe";

import { CloudflareConnectionController } from "@src/cloudflare/controllers/cloudflare-connection/cloudflare-connection.controller";
import {
  CloudflareConnectionResponseSchema,
  ConnectCloudflareRequestSchema,
  FindCloudflareConnectionResponseSchema
} from "@src/cloudflare/http-schemas/cloudflare-connection.schema";
import { createRoute } from "@src/core/lib/create-route/create-route";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { OpenApiHonoHandler } from "@src/core/services/open-api-hono-handler/open-api-hono-handler";
import { SECURITY_BEARER } from "@src/core/services/openapi-docs/openapi-security";

export const cloudflareConnectionRouter = new OpenApiHonoHandler();

const PATH = "/v1/cloudflare-connection";
const TAGS = ["Cloudflare"];

const getCloudflareConnectionRoute = createRoute({
  method: "get",

  operationId: "getCloudflareConnection",
  path: PATH,
  summary: "Read the organization's Cloudflare connection",
  tags: TAGS,
  security: SECURITY_BEARER,
  featureFlag: FeatureFlags.DEPLOYMENT_FAILOVER,
  responses: {
    200: { description: "The connection, or null when there is none", content: { "application/json": { schema: FindCloudflareConnectionResponseSchema } } },
    401: { description: "Unauthorized" },
    403: { description: "Not an owner or admin of the organization, or not a signed-in session" }
  }
});

cloudflareConnectionRouter.openapi(getCloudflareConnectionRoute, async function routeGetCloudflareConnection(c) {
  return c.json(await container.resolve(CloudflareConnectionController).find({ authMethod: c.get("authMethod") }), 200);
});

const updateCloudflareConnectionRoute = createRoute({
  method: "put",
  operationId: "updateCloudflareConnection",
  path: PATH,
  summary: "Connect Cloudflare to the organization",
  description:
    "Checks the token with Cloudflare, then stores it encrypted, replacing any earlier one. Console uses it only to point a deployment's own domains at its new provider after a move.",
  tags: TAGS,
  security: SECURITY_BEARER,
  featureFlag: FeatureFlags.DEPLOYMENT_FAILOVER,
  bodyLimit: { maxSize: 4 * 1024 },
  request: { body: { required: true, content: { "application/json": { schema: ConnectCloudflareRequestSchema } } } },
  responses: {
    200: { description: "The connection", content: { "application/json": { schema: CloudflareConnectionResponseSchema } } },
    400: { description: "Not a Cloudflare API token" },
    401: { description: "Unauthorized" },
    403: { description: "Not an owner or admin of the organization, or not a signed-in session" },
    422: { description: "Cloudflare refused the token, or it reaches no domain or too many" },
    503: { description: "Cloudflare could not be reached" }
  }
});

cloudflareConnectionRouter.openapi(updateCloudflareConnectionRoute, async function routeUpdateCloudflareConnection(c) {
  return c.json(await container.resolve(CloudflareConnectionController).connect(c.req.valid("json").data, { authMethod: c.get("authMethod") }), 200);
});

const deleteCloudflareConnectionRoute = createRoute({
  method: "delete",
  operationId: "deleteCloudflareConnection",
  path: PATH,
  summary: "Disconnect Cloudflare from the organization",
  description: "Deletes the stored token. Delete it on Cloudflare as well, since it keeps working there until you do.",
  tags: TAGS,
  security: SECURITY_BEARER,
  featureFlag: FeatureFlags.DEPLOYMENT_FAILOVER,
  responses: {
    204: { description: "Cloudflare is disconnected" },
    401: { description: "Unauthorized" },
    403: { description: "Not an owner or admin of the organization, or not a signed-in session" }
  }
});

cloudflareConnectionRouter.openapi(deleteCloudflareConnectionRoute, async function routeDeleteCloudflareConnection(c) {
  await container.resolve(CloudflareConnectionController).disconnect({ authMethod: c.get("authMethod") });

  return c.body(null, 204);
});
