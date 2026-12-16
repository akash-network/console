import createError from "http-errors";
import { container } from "tsyringe";
import { z } from "zod";

import { createRoute } from "@src/core/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/core/services/open-api-hono-handler/open-api-hono-handler";
import { SECURITY_NONE } from "@src/core/services/openapi-docs/openapi-security";
import { AppBuildLogsQuerySchema, AppBuildReportParamsSchema, AppBuildResultRequestSchema } from "../http-schemas/app.schema";
import { RegistryTokenQuerySchema, RegistryTokenResponseSchema } from "../http-schemas/registry.schema";
import { AppBuildService } from "../services/app-build/app-build.service";
import { GithubWebhookService } from "../services/github-webhook/github-webhook.service";
import { RegistryRealmService } from "../services/registry-realm/registry-realm.service";

/**
 * Called by build leases, registry clients and GitHub, which sign in with a per-build token, a registry credential and a signature instead of a user.
 * None is behind the feature flag, which is evaluated per user and would otherwise turn every machine away.
 */
export const gitDeploymentMachineCallbacksRouter = new OpenApiHonoHandler();

export const BUILD_TOKEN_HEADER = "x-console-build-token";

const MAX_LOG_CHUNK_BYTES = 512 * 1024;
const MAX_WEBHOOK_BYTES = 1024 * 1024;

function buildTokenOf(header: string | undefined): string {
  if (!header) throw createError(401, "Unknown build or token");

  return header;
}

const appendAppBuildLogsRoute = createRoute({
  method: "post",
  path: "/v1/app-builds/{buildId}/logs",
  summary: "Receive a part of a build's log from its build lease",
  tags: ["Apps"],
  security: SECURITY_NONE,
  hiddenInOpenApiDocs: true,
  bodyLimit: { maxSize: MAX_LOG_CHUNK_BYTES },
  request: { params: AppBuildReportParamsSchema, query: AppBuildLogsQuerySchema, body: { content: { "text/plain": { schema: z.string() } } } },
  responses: {
    204: { description: "The part is stored, was stored before, or came after the build stopped taking logs" },
    401: { description: "Unknown build or token" },
    409: { description: "An earlier part of the log is missing, or another part was stored at the same time" }
  }
});

gitDeploymentMachineCallbacksRouter.openapi(appendAppBuildLogsRoute, async function routeAppendAppBuildLogs(c) {
  const chunk = Buffer.from(await c.req.arrayBuffer());
  await container
    .resolve(AppBuildService)
    .appendLogs(c.req.valid("param").buildId, buildTokenOf(c.req.header(BUILD_TOKEN_HEADER)), c.req.valid("query").offset, chunk);
  return c.body(null, 204);
});

const reportAppBuildResultRoute = createRoute({
  method: "post",
  path: "/v1/app-builds/{buildId}/result",
  summary: "Receive the outcome of a build from its build lease",
  tags: ["Apps"],
  security: SECURITY_NONE,
  hiddenInOpenApiDocs: true,
  bodyLimit: { maxSize: 1024 },
  request: { params: AppBuildReportParamsSchema, body: { required: true, content: { "application/json": { schema: AppBuildResultRequestSchema } } } },
  responses: {
    204: { description: "The outcome is recorded, or the build had already ended" },
    401: { description: "Unknown build or token" }
  }
});

gitDeploymentMachineCallbacksRouter.openapi(reportAppBuildResultRoute, async function routeReportAppBuildResult(c) {
  await container
    .resolve(AppBuildService)
    .reportResult(c.req.valid("param").buildId, buildTokenOf(c.req.header(BUILD_TOKEN_HEADER)), c.req.valid("json").status);
  return c.body(null, 204);
});

const githubWebhookRoute = createRoute({
  method: "post",
  path: "/v1/github/webhooks",
  summary: "Receive events from the Console GitHub App",
  tags: ["GitHub"],
  security: SECURITY_NONE,
  hiddenInOpenApiDocs: true,
  additionalContentTypes: ["application/json"],
  bodyLimit: { maxSize: MAX_WEBHOOK_BYTES },
  request: { body: { content: { "text/plain": { schema: z.string() } } } },
  responses: {
    204: { description: "The event is handled, or was handled before" },
    400: { description: "The delivery carries no id or event name" },
    401: { description: "Invalid signature" }
  }
});

gitDeploymentMachineCallbacksRouter.openapi(githubWebhookRoute, async function routeGithubWebhook(c) {
  const id = c.req.header("x-github-delivery");
  const event = c.req.header("x-github-event");

  if (!id || !event) throw createError(400, "Missing delivery id or event name");

  await container.resolve(GithubWebhookService).receive({ id, event, signature: c.req.header("x-hub-signature-256"), payload: await c.req.text() });
  return c.body(null, 204);
});

const getRegistryTokenRoute = createRoute({
  method: "get",
  path: "/v1/registry/token",
  summary: "Exchange a registry credential for a token scoped to what it may pull or push",
  tags: ["Apps"],
  security: SECURITY_NONE,
  hiddenInOpenApiDocs: true,
  request: { query: RegistryTokenQuerySchema },
  responses: {
    200: {
      description: "A token carrying the requested access the credential allows",
      content: { "application/json": { schema: RegistryTokenResponseSchema } }
    },
    401: { description: "Invalid registry credentials" },
    503: { description: "The image registry does not use token auth" }
  }
});

gitDeploymentMachineCallbacksRouter.openapi(getRegistryTokenRoute, async function routeGetRegistryToken(c) {
  const scopes = [c.req.valid("query").scope ?? []].flat();
  return c.json(await container.resolve(RegistryRealmService).exchange({ authorization: c.req.header("authorization"), scopes }), 200);
});
