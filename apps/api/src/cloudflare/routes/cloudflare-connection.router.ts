import { container } from "tsyringe";

import { CloudflareConnectionController } from "@src/cloudflare/controllers/cloudflare-connection/cloudflare-connection.controller";
import {
  ChooseCloudflareDomainsRequestSchema,
  CloudflareAuthorizationResponseSchema,
  CloudflareConnectionResponseSchema,
  CloudflareDomainsResponseSchema,
  CompleteCloudflareAuthorizationRequestSchema,
  ConnectCloudflareRequestSchema,
  FindCloudflareConnectionResponseSchema
} from "@src/cloudflare/http-schemas/cloudflare-connection.schema";
import { createRoute } from "@src/core/lib/create-route/create-route";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { OpenApiHonoHandler } from "@src/core/services/open-api-hono-handler/open-api-hono-handler";
import { SECURITY_BEARER } from "@src/core/services/openapi-docs/openapi-security";

export const cloudflareConnectionRouter = new OpenApiHonoHandler();

const PATH = "/v1/cloudflare-connection";
const AUTHORIZATION_PATH = `${PATH}/authorization`;
const DOMAINS_PATH = `${PATH}/domains`;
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
  description:
    "Deletes the stored access. Console also asks Cloudflare to end an authorization; if Cloudflare doesn't answer, remove it there. An API token keeps working until you delete it on Cloudflare.",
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

const createCloudflareAuthorizationRoute = createRoute({
  method: "post",
  operationId: "createCloudflareAuthorization",
  path: AUTHORIZATION_PATH,
  summary: "Start connecting Cloudflare by authorizing Console",
  description: "Returns the page on Cloudflare where the owner authorizes Console. Only the user who started it can complete it, for the same organization.",
  tags: TAGS,
  security: SECURITY_BEARER,
  featureFlag: FeatureFlags.DEPLOYMENT_FAILOVER,
  responses: {
    201: { description: "Where to authorize Console", content: { "application/json": { schema: CloudflareAuthorizationResponseSchema } } },
    401: { description: "Unauthorized" },
    403: { description: "Not an owner or admin of the organization, or not a signed-in session" },
    503: { description: "This Console can't be authorized on Cloudflare" }
  }
});

cloudflareConnectionRouter.openapi(createCloudflareAuthorizationRoute, async function routeCreateCloudflareAuthorization(c) {
  return c.json(await container.resolve(CloudflareConnectionController).startAuthorization({ authMethod: c.get("authMethod") }), 201);
});

const updateCloudflareAuthorizationRoute = createRoute({
  method: "put",
  operationId: "updateCloudflareAuthorization",
  path: AUTHORIZATION_PATH,
  summary: "Complete connecting Cloudflare with what it sent back",
  description:
    "Stores the access encrypted, replacing any earlier connection. Domains chosen before stay chosen if the authorization reaches them; no others are updated.",
  tags: TAGS,
  security: SECURITY_BEARER,
  featureFlag: FeatureFlags.DEPLOYMENT_FAILOVER,
  bodyLimit: { maxSize: 16 * 1024 },
  request: { body: { required: true, content: { "application/json": { schema: CompleteCloudflareAuthorizationRequestSchema } } } },
  responses: {
    200: { description: "The connection", content: { "application/json": { schema: CloudflareConnectionResponseSchema } } },
    400: { description: "Started by someone else, for another organization or too long ago" },
    401: { description: "Unauthorized" },
    403: { description: "Not an owner or admin of the organization, or not a signed-in session" },
    422: { description: "The authorization reaches no domain or too many" },
    503: { description: "Cloudflare could not be reached" }
  }
});

cloudflareConnectionRouter.openapi(updateCloudflareAuthorizationRoute, async function routeUpdateCloudflareAuthorization(c) {
  return c.json(
    await container.resolve(CloudflareConnectionController).completeAuthorization(c.req.valid("json").data, { authMethod: c.get("authMethod") }),
    200
  );
});

const listCloudflareDomainsRoute = createRoute({
  method: "get",
  operationId: "listCloudflareDomains",
  path: DOMAINS_PATH,
  summary: "List the domains Console could be allowed to update",
  tags: TAGS,
  security: SECURITY_BEARER,
  featureFlag: FeatureFlags.DEPLOYMENT_FAILOVER,
  responses: {
    200: { description: "The domains", content: { "application/json": { schema: CloudflareDomainsResponseSchema } } },
    401: { description: "Unauthorized" },
    403: { description: "Not an owner or admin of the organization, or not a signed-in session" },
    404: { description: "Cloudflare isn't connected" },
    422: { description: "Cloudflare no longer accepts the connection, or it reaches too many domains" },
    503: { description: "Cloudflare could not be reached" }
  }
});

cloudflareConnectionRouter.openapi(listCloudflareDomainsRoute, async function routeListCloudflareDomains(c) {
  return c.json(await container.resolve(CloudflareConnectionController).listDomains({ authMethod: c.get("authMethod") }), 200);
});

const updateCloudflareDomainsRoute = createRoute({
  method: "put",
  operationId: "updateCloudflareDomains",
  path: DOMAINS_PATH,
  summary: "Choose the domains Console may update",
  tags: TAGS,
  security: SECURITY_BEARER,
  featureFlag: FeatureFlags.DEPLOYMENT_FAILOVER,
  request: { body: { required: true, content: { "application/json": { schema: ChooseCloudflareDomainsRequestSchema } } } },
  responses: {
    200: { description: "The connection", content: { "application/json": { schema: CloudflareConnectionResponseSchema } } },
    400: { description: "No domain, or too many" },
    401: { description: "Unauthorized" },
    403: { description: "Not an owner or admin of the organization, or not a signed-in session" },
    404: { description: "Cloudflare isn't connected" },
    409: { description: "Cloudflare was connected again meanwhile" },
    422: { description: "Cloudflare no longer accepts the connection, or doesn't let Console read a chosen domain's DNS records" },
    503: { description: "Cloudflare could not be reached" }
  }
});

cloudflareConnectionRouter.openapi(updateCloudflareDomainsRoute, async function routeUpdateCloudflareDomains(c) {
  return c.json(await container.resolve(CloudflareConnectionController).chooseDomains(c.req.valid("json").data, { authMethod: c.get("authMethod") }), 200);
});
