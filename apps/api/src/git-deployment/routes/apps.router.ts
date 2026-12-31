import { container } from "tsyringe";

import { createRoute } from "@src/core/lib/create-route/create-route";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { OpenApiHonoHandler } from "@src/core/services/open-api-hono-handler/open-api-hono-handler";
import { SECURITY_BEARER_OR_API_KEY } from "@src/core/services/openapi-docs/openapi-security";
import { AppController } from "../controllers/app/app.controller";
import {
  AppBuildParamsSchema,
  AppBuildResponseSchema,
  AppBuildWithLogsResponseSchema,
  AppIdParamsSchema,
  AppResponseSchema,
  CreateAppRequestSchema,
  CreateAppResponseSchema,
  InspectAppRepositoryRequestSchema,
  InspectAppRepositoryResponseSchema,
  ListAppBuildsResponseSchema,
  ListAppsResponseSchema
} from "../http-schemas/app.schema";

export const appsRouter = new OpenApiHonoHandler();

const TAGS = ["Apps"];
const REQUEST_BODY_LIMIT = { maxSize: 128 * 1024 };

const previewAppRepositoryRoute = createRoute({
  method: "post",
  operationId: "previewAppRepository",
  path: "/v1/app-repositories/preview",
  summary: "Read what Console needs to import a GitHub repository",
  description: "Answers with the repository's branches and the framework Console recognises, without creating anything.",
  tags: TAGS,
  security: SECURITY_BEARER_OR_API_KEY,
  featureFlag: FeatureFlags.GIT_DEPLOYMENTS,
  bodyLimit: REQUEST_BODY_LIMIT,
  request: { body: { required: true, content: { "application/json": { schema: InspectAppRepositoryRequestSchema } } } },
  responses: {
    200: { description: "What Console found in the repository", content: { "application/json": { schema: InspectAppRepositoryResponseSchema } } },
    400: { description: "The repository is not a GitHub repository name or address" },
    401: { description: "Unauthorized" },
    404: { description: "The repository does not exist or cannot be read" }
  }
});

appsRouter.openapi(previewAppRepositoryRoute, async function routePreviewAppRepository(c) {
  return c.json(await container.resolve(AppController).inspectRepository(c.req.valid("json").data), 200);
});

const createAppRoute = createRoute({
  method: "post",
  operationId: "createApp",
  path: "/v1/apps",
  summary: "Import a GitHub repository as an App and deploy it",
  description:
    "Console builds the newest commit of the production branch into an image and deploys it. The answer carries the first build, which reports progress.",
  tags: TAGS,
  security: SECURITY_BEARER_OR_API_KEY,
  featureFlag: FeatureFlags.GIT_DEPLOYMENTS,
  bodyLimit: REQUEST_BODY_LIMIT,
  request: { body: { required: true, content: { "application/json": { schema: CreateAppRequestSchema } } } },
  responses: {
    201: {
      description: "The App, with its first build queued and what Console expects to go wrong with it",
      content: { "application/json": { schema: CreateAppResponseSchema } }
    },
    400: { description: "Invalid request body, or the branch does not exist" },
    401: { description: "Unauthorized" },
    404: { description: "The repository does not exist or cannot be read" }
  }
});

appsRouter.openapi(createAppRoute, async function routeCreateApp(c) {
  return c.json(await container.resolve(AppController).create(c.req.valid("json").data), 201);
});

const listAppsRoute = createRoute({
  method: "get",
  operationId: "listApps",
  path: "/v1/apps",
  summary: "List the organization's Apps, newest first",
  tags: TAGS,
  security: SECURITY_BEARER_OR_API_KEY,
  featureFlag: FeatureFlags.GIT_DEPLOYMENTS,
  responses: {
    200: { description: "The Apps the caller can read", content: { "application/json": { schema: ListAppsResponseSchema } } },
    401: { description: "Unauthorized" }
  }
});

appsRouter.openapi(listAppsRoute, async function routeListApps(c) {
  return c.json(await container.resolve(AppController).list(), 200);
});

const getAppRoute = createRoute({
  method: "get",
  operationId: "getApp",
  path: "/v1/apps/{id}",
  summary: "Read an App",
  tags: TAGS,
  security: SECURITY_BEARER_OR_API_KEY,
  featureFlag: FeatureFlags.GIT_DEPLOYMENTS,
  request: { params: AppIdParamsSchema },
  responses: {
    200: { description: "The App with its latest build", content: { "application/json": { schema: AppResponseSchema } } },
    401: { description: "Unauthorized" },
    404: { description: "App not found" }
  }
});

appsRouter.openapi(getAppRoute, async function routeGetApp(c) {
  return c.json(await container.resolve(AppController).get(c.req.valid("param").id), 200);
});

const deleteAppRoute = createRoute({
  method: "delete",
  operationId: "deleteApp",
  path: "/v1/apps/{id}",
  summary: "Delete an App and close what it runs",
  description: "Stops any build in progress and starts closing the production deployment, then removes the App.",
  tags: TAGS,
  security: SECURITY_BEARER_OR_API_KEY,
  featureFlag: FeatureFlags.GIT_DEPLOYMENTS,
  request: { params: AppIdParamsSchema },
  responses: {
    204: { description: "The App is deleted and its production deployment is closing" },
    401: { description: "Unauthorized" },
    404: { description: "App not found" },
    409: { description: "Another change to the App is still in progress (`app_busy`)" }
  }
});

appsRouter.openapi(deleteAppRoute, async function routeDeleteApp(c) {
  await container.resolve(AppController).remove(c.req.valid("param").id);
  return c.body(null, 204);
});

const listAppBuildsRoute = createRoute({
  method: "get",
  operationId: "listAppBuilds",
  path: "/v1/apps/{id}/builds",
  summary: "List an App's deployment history, newest first",
  tags: TAGS,
  security: SECURITY_BEARER_OR_API_KEY,
  featureFlag: FeatureFlags.GIT_DEPLOYMENTS,
  request: { params: AppIdParamsSchema },
  responses: {
    200: { description: "The App's most recent builds", content: { "application/json": { schema: ListAppBuildsResponseSchema } } },
    401: { description: "Unauthorized" },
    404: { description: "App not found" }
  }
});

appsRouter.openapi(listAppBuildsRoute, async function routeListAppBuilds(c) {
  return c.json(await container.resolve(AppController).listBuilds(c.req.valid("param").id), 200);
});

const createAppBuildRoute = createRoute({
  method: "post",
  operationId: "createAppBuild",
  path: "/v1/apps/{id}/builds",
  summary: "Build and deploy the newest commit of the production branch",
  description: "Replaces any build of this App that has not finished.",
  tags: TAGS,
  security: SECURITY_BEARER_OR_API_KEY,
  featureFlag: FeatureFlags.GIT_DEPLOYMENTS,
  request: { params: AppIdParamsSchema },
  responses: {
    201: { description: "The queued build", content: { "application/json": { schema: AppBuildResponseSchema } } },
    401: { description: "Unauthorized" },
    404: { description: "App not found" },
    409: { description: "Another change to the App is still in progress (`app_busy`)" }
  }
});

appsRouter.openapi(createAppBuildRoute, async function routeCreateAppBuild(c) {
  return c.json(await container.resolve(AppController).redeploy(c.req.valid("param").id), 201);
});

const getAppBuildRoute = createRoute({
  method: "get",
  operationId: "getAppBuild",
  path: "/v1/apps/{id}/builds/{buildId}",
  summary: "Read a build with its log",
  tags: TAGS,
  security: SECURITY_BEARER_OR_API_KEY,
  featureFlag: FeatureFlags.GIT_DEPLOYMENTS,
  request: { params: AppBuildParamsSchema },
  responses: {
    200: { description: "The build and the log it has written so far", content: { "application/json": { schema: AppBuildWithLogsResponseSchema } } },
    401: { description: "Unauthorized" },
    404: { description: "App or build not found" }
  }
});

appsRouter.openapi(getAppBuildRoute, async function routeGetAppBuild(c) {
  const { id, buildId } = c.req.valid("param");
  return c.json(await container.resolve(AppController).getBuild(id, buildId), 200);
});

const createAppBuildRollbackRoute = createRoute({
  method: "post",
  operationId: "createAppBuildRollback",
  path: "/v1/apps/{id}/builds/{buildId}/rollback",
  summary: "Point production back at an earlier build",
  description: "Deploys the image that build produced, so nothing is built again.",
  tags: TAGS,
  security: SECURITY_BEARER_OR_API_KEY,
  featureFlag: FeatureFlags.GIT_DEPLOYMENTS,
  request: { params: AppBuildParamsSchema },
  responses: {
    201: { description: "The deployment that rolls production back", content: { "application/json": { schema: AppBuildResponseSchema } } },
    401: { description: "Unauthorized" },
    404: { description: "App or build not found" },
    409: { description: "The build never became ready, production already runs it, or another change to the App is still in progress (`app_busy`)" }
  }
});

appsRouter.openapi(createAppBuildRollbackRoute, async function routeCreateAppBuildRollback(c) {
  const { id, buildId } = c.req.valid("param");
  return c.json(await container.resolve(AppController).rollback(id, buildId), 201);
});
