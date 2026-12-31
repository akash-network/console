import { container } from "tsyringe";

import { createRoute } from "@src/core/lib/create-route/create-route";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { OpenApiHonoHandler } from "@src/core/services/open-api-hono-handler/open-api-hono-handler";
import { SECURITY_BEARER } from "@src/core/services/openapi-docs/openapi-security";
import { GithubController } from "../controllers/github/github.controller";
import {
  ConnectGithubInstallationRequestSchema,
  CreateGithubAuthorizationRequestSchema,
  GithubAuthorizationResponseSchema,
  GithubAuthorizeUrlResponseSchema,
  GithubConnectionResponseSchema,
  GithubInstallationParamsSchema,
  GithubInstallationResponseSchema,
  GithubInstallUrlResponseSchema,
  ListGithubRepositoriesResponseSchema
} from "../http-schemas/github.schema";

export const githubRouter = new OpenApiHonoHandler();

const TAGS = ["GitHub"];

const listGithubInstallationsRoute = createRoute({
  method: "get",
  operationId: "listGithubInstallations",
  path: "/v1/github/installations",
  summary: "List the GitHub accounts connected to the organization",
  tags: TAGS,
  security: SECURITY_BEARER,
  featureFlag: FeatureFlags.GIT_DEPLOYMENTS,
  responses: {
    200: { description: "The connected GitHub accounts", content: { "application/json": { schema: GithubConnectionResponseSchema } } },
    401: { description: "Unauthorized" }
  }
});

githubRouter.openapi(listGithubInstallationsRoute, async function routeListGithubInstallations(c) {
  return c.json(await container.resolve(GithubController).getConnection(), 200);
});

const createGithubInstallUrlRoute = createRoute({
  method: "post",
  operationId: "createGithubInstallUrl",
  path: "/v1/github/install-urls",
  summary: "Start connecting a GitHub account",
  description: "Answers with the address of GitHub's own screen, where the user installs the app and picks the repositories Console may read.",
  tags: TAGS,
  security: SECURITY_BEARER,
  featureFlag: FeatureFlags.GIT_DEPLOYMENTS,
  responses: {
    201: { description: "Where to send the user", content: { "application/json": { schema: GithubInstallUrlResponseSchema } } },
    401: { description: "Unauthorized" },
    503: { description: "This Console environment has no GitHub App" }
  }
});

githubRouter.openapi(createGithubInstallUrlRoute, async function routeCreateGithubInstallUrl(c) {
  return c.json(await container.resolve(GithubController).createInstallUrl(), 201);
});

const createGithubAuthorizeUrlRoute = createRoute({
  method: "post",
  operationId: "createGithubAuthorizeUrl",
  path: "/v1/github/authorize-urls",
  summary: "Start connecting a GitHub account the app may already be installed on",
  description: "Answers with the address of GitHub's authorization screen, which sends the user back to Console with the installations they can reach.",
  tags: TAGS,
  security: SECURITY_BEARER,
  featureFlag: FeatureFlags.GIT_DEPLOYMENTS,
  responses: {
    201: { description: "Where to send the user", content: { "application/json": { schema: GithubAuthorizeUrlResponseSchema } } },
    401: { description: "Unauthorized" },
    503: { description: "This Console environment has no GitHub App" }
  }
});

githubRouter.openapi(createGithubAuthorizeUrlRoute, async function routeCreateGithubAuthorizeUrl(c) {
  return c.json(await container.resolve(GithubController).createAuthorizeUrl(), 201);
});

const createGithubAuthorizationRoute = createRoute({
  method: "post",
  operationId: "createGithubAuthorization",
  path: "/v1/github/authorizations",
  summary: "List the GitHub installations a user can connect",
  description:
    "Takes what GitHub's authorization screen sent the user back with, and lists the installations of the app the user can reach, each with a choice that connects it.",
  tags: TAGS,
  security: SECURITY_BEARER,
  featureFlag: FeatureFlags.GIT_DEPLOYMENTS,
  bodyLimit: { maxSize: 8 * 1024 },
  request: { body: { required: true, content: { "application/json": { schema: CreateGithubAuthorizationRequestSchema } } } },
  responses: {
    201: { description: "The installations the user can connect", content: { "application/json": { schema: GithubAuthorizationResponseSchema } } },
    400: { description: "The connection was started elsewhere, has expired, or GitHub refused the authorization" },
    401: { description: "Unauthorized" },
    503: { description: "This Console environment has no GitHub App" }
  }
});

githubRouter.openapi(createGithubAuthorizationRoute, async function routeCreateGithubAuthorization(c) {
  return c.json(await container.resolve(GithubController).createAuthorization(c.req.valid("json").data), 201);
});

const createGithubInstallationRoute = createRoute({
  method: "post",
  operationId: "createGithubInstallation",
  path: "/v1/github/installations",
  summary: "Finish connecting a GitHub account",
  description:
    "Takes what GitHub sent the user back with, or a choice from the authorizations endpoint, and connects the installation once GitHub lists it among the installations the user can reach.",
  tags: TAGS,
  security: SECURITY_BEARER,
  featureFlag: FeatureFlags.GIT_DEPLOYMENTS,
  bodyLimit: { maxSize: 8 * 1024 },
  request: { body: { required: true, content: { "application/json": { schema: ConnectGithubInstallationRequestSchema } } } },
  responses: {
    201: { description: "The connected GitHub account", content: { "application/json": { schema: GithubInstallationResponseSchema } } },
    400: { description: "The connection was started elsewhere, has expired, or GitHub refused the authorization" },
    401: { description: "Unauthorized" },
    403: { description: "The user's GitHub account cannot reach this installation" }
  }
});

githubRouter.openapi(createGithubInstallationRoute, async function routeCreateGithubInstallation(c) {
  return c.json(await container.resolve(GithubController).connect(c.req.valid("json").data), 201);
});

const listGithubInstallationRepositoriesRoute = createRoute({
  method: "get",
  operationId: "listGithubInstallationRepositories",
  path: "/v1/github/installations/{id}/repositories",
  summary: "List the repositories a connected GitHub account lets Console read",
  tags: TAGS,
  security: SECURITY_BEARER,
  featureFlag: FeatureFlags.GIT_DEPLOYMENTS,
  request: { params: GithubInstallationParamsSchema },
  responses: {
    200: { description: "The repositories chosen on GitHub", content: { "application/json": { schema: ListGithubRepositoriesResponseSchema } } },
    401: { description: "Unauthorized" },
    404: { description: "The GitHub account is not connected to the organization" }
  }
});

githubRouter.openapi(listGithubInstallationRepositoriesRoute, async function routeListGithubInstallationRepositories(c) {
  return c.json(await container.resolve(GithubController).listRepositories(c.req.valid("param").id), 200);
});
