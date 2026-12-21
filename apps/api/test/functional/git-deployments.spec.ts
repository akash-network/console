import { faker } from "@faker-js/faker";
import { serve, type ServerType } from "@hono/node-server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "bun:test";
import { eq } from "drizzle-orm";
import nock from "nock";
import { generateKeyPairSync } from "node:crypto";
import { container } from "tsyringe";

import { ApiKeyRepository } from "@src/auth/repositories/api-key/api-key.repository";
import { ApiKeyGeneratorService } from "@src/auth/services/api-key/api-key-generator.service";
import { UserAuthTokenService } from "@src/auth/services/user-auth-token/user-auth-token.service";
import type { ApiPgDatabase } from "@src/core";
import { JOB_NAME, POSTGRES_DB, resolveTable } from "@src/core";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import type {
  AppBuildResponse,
  AppBuildWithLogsResponse,
  AppResponse,
  ListAppBuildsResponse,
  ListAppsResponse
} from "@src/git-deployment/http-schemas/app.schema";
import type {
  GithubAuthorizationResponse,
  GithubAuthorizeUrlResponse,
  GithubInstallUrlResponse,
  ListGithubRepositoriesResponse
} from "@src/git-deployment/http-schemas/github.schema";
import { signInstallState } from "@src/git-deployment/lib/install-state/install-state";
import { mintReportToken } from "@src/git-deployment/lib/report-token/report-token";
import { APP_RUNTIME } from "@src/git-deployment/providers/app-runtime.provider";
import { AdvanceAppBuildHandler } from "@src/git-deployment/services/advance-app-build/advance-app-build.handler";
import { AdvanceAppBuild } from "@src/git-deployment/services/advance-app-build/advance-app-build.job";
import {
  BUILD_FAILED_MESSAGE,
  IMAGE_SIZE_UNKNOWN_MESSAGE,
  NO_IMAGE_MESSAGE,
  SUPERSEDED_MESSAGE,
  UNBOUND_IMAGE_MESSAGE
} from "@src/git-deployment/services/app-build/app-build.service";
import { PruneAppImagesHandler } from "@src/git-deployment/services/prune-app-images/prune-app-images.handler";
import { QueuePushedAppBuildHandler } from "@src/git-deployment/services/queue-pushed-app-build/queue-pushed-app-build.handler";
import { QueuePushedAppBuild } from "@src/git-deployment/services/queue-pushed-app-build/queue-pushed-app-build.job";
import { ProjectRepository } from "@src/organization/repositories/project/project.repository";
import { app } from "@src/rest-app";
import type { UserOutput } from "@src/user/repositories";

import { createGithubInstallationId, seedApp, seedAppBuild, seedGithubInstallation } from "@test/seeders/db/git-deployment.seeder";
import {
  fileIntoPersonalOrganization,
  seedOrganizationMember,
  seedOrganizationWithOwner,
  seedProject,
  seedProjectMember
} from "@test/seeders/db/organization.seeder";
import { seedOrganizationWallet, seedUser } from "@test/seeders/db/user-with-wallet.seeder";
import { buildRefOf, FakeAppRuntime, UNFUNDED_MESSAGE } from "@test/services/fake-app-runtime";
import { FAKE_GITHUB_OAUTH_CODE, FakeGithub } from "@test/services/fake-github";
import { expectJobCompleted, findJobRows, makeJobDue, useJobWorkers } from "@test/services/job-queue-harness";

const JOB = AdvanceAppBuild[JOB_NAME];
const REGISTRY_HOST = "registry.git-deployments.test";
const WEB_URL = "http://console.git-deployments.test";
const GITHUB_APP_SLUG = "akash-console-functional";
const GITHUB_APP_CLIENT_SECRET = faker.string.alphanumeric(32);
const WEBHOOK_SECRET = faker.string.alphanumeric(32);
const MB = 1024 * 1024;
const GB = 1024 * MB;
const CONFIG_BYTES = 4_000;
const PAT_REQUESTS_PER_USER = 20;
const NEXT_APP = { "package.json": JSON.stringify({ name: "web", dependencies: { next: "15.0.0" } }), "pages/index.js": "export default () => 'hi';\n" };
const MONOREPO = {
  "package.json": JSON.stringify({ name: "monorepo", workspaces: ["apps/*"] }),
  "apps/web/package.json": JSON.stringify({ name: "web", dependencies: { astro: "5.0.0" } }),
  "apps/web/src/pages/index.astro": "<h1>hi</h1>\n"
};

const FLAG_GATED_ROUTES = [
  { method: "POST", path: "/v1/app-repositories/preview" },
  { method: "POST", path: "/v1/apps" },
  { method: "GET", path: "/v1/apps" },
  { method: "GET", path: "/v1/apps/{id}" },
  { method: "DELETE", path: "/v1/apps/{id}" },
  { method: "GET", path: "/v1/apps/{id}/builds" },
  { method: "POST", path: "/v1/apps/{id}/builds" },
  { method: "GET", path: "/v1/apps/{id}/builds/{buildId}" },
  { method: "POST", path: "/v1/apps/{id}/builds/{buildId}/rollback" },
  { method: "GET", path: "/v1/github/installations" },
  { method: "POST", path: "/v1/github/install-urls" },
  { method: "POST", path: "/v1/github/authorize-urls" },
  { method: "POST", path: "/v1/github/authorizations" },
  { method: "POST", path: "/v1/github/installations" },
  { method: "GET", path: "/v1/github/installations/{id}/repositories" }
];

const runtime = new FakeAppRuntime();
container.register(APP_RUNTIME, { useValue: runtime });

const jobWorkers = useJobWorkers(() => [
  container.resolve(AdvanceAppBuildHandler),
  container.resolve(QueuePushedAppBuildHandler),
  container.resolve(PruneAppImagesHandler)
]);

describe("Git deployments", () => {
  let server: ServerType;
  let apiUrl: string;
  let github: FakeGithub;

  beforeAll(async () => {
    ({ server, url: apiUrl } = await startApiServer());
    github = await new FakeGithub({ consoleUrl: WEB_URL, webhookUrl: `${apiUrl}/v1/github/webhooks`, webhookSecret: WEBHOOK_SECRET }).start();
    configureGitDeployments(github.url, apiUrl);
    const { startWorkers } = await jobWorkers();
    await startWorkers();
  }, 30_000);

  afterEach(() => {
    vi.restoreAllMocks();
    nock.cleanAll();
  });

  afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    await github.close();
  });

  describe("when git_deployments is off", () => {
    it.each(FLAG_GATED_ROUTES)("answers $method $path like an unknown path", async ({ method, path }) => {
      const { owner, request } = await setup({ gitDeploymentsOn: false });
      const body = method === "GET" ? undefined : {};

      const response = await request(
        path.replace(/\{[^}]+\}/g, () => faker.string.uuid()),
        { method, token: owner.token, body }
      );
      const unknownPathResponse = await request(`/v1/${faker.string.alphanumeric(24)}`, { method, token: owner.token, body });

      expect(response.status).toBe(404);
      expect(await response.text()).toBe(await unknownPathResponse.text());
    });

    it("keeps the build reports and GitHub webhooks answering, since machines carry no flag", async () => {
      const { reportLogs, reportResult } = await setup({ gitDeploymentsOn: false });
      const buildId = faker.string.uuid();

      const responses = await Promise.all([
        reportLogs(buildId, { offset: 0, chunk: "Fetching\n", token: "unknown" }),
        reportResult(buildId, { status: "succeeded", token: "unknown" }),
        github.deliver("ping", { zen: "Keep it logically awesome." }, faker.string.uuid(), "not-the-webhook-secret")
      ]);

      expect(responses.map(({ status }) => status)).toEqual([401, 401, 401]);
    });
  });

  describe("GitHub connection", () => {
    it("connects the installation a user comes back with from GitHub's install screen", async () => {
      const { owner, request, findInstallations } = await setup();

      const installUrlResponse = await request("/v1/github/install-urls", { method: "POST", token: owner.token });
      const { data } = (await installUrlResponse.json()) as GithubInstallUrlResponse;
      const callback = await followInstallScreen(data.url);
      const response = await request("/v1/github/installations", { method: "POST", token: owner.token, body: { data: callback } });

      const installUrl = new URL(data.url);
      expect(installUrlResponse.status).toBe(201);
      expect(`${installUrl.origin}${installUrl.pathname}`).toBe(`${github.url}/apps/${GITHUB_APP_SLUG}/installations/new`);
      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({ data: { id: expect.any(String), accountLogin: github.accountLogin, accountType: "Organization" } });
      expect(await findInstallations(owner.organization.id)).toEqual([
        expect.objectContaining({ installationId: String(github.installationId), userId: owner.user.id, removedAt: null })
      ]);
    });

    it("refuses a connection started by another user", async () => {
      const { owner, signUp, request, findInstallations } = await setup();
      const someoneElse = await signUp();

      const response = await request("/v1/github/installations", {
        method: "POST",
        token: owner.token,
        body: { data: { installationId: String(github.installationId), code: FAKE_GITHUB_OAUTH_CODE, state: installStateFor(someoneElse) } }
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "github_install_state_invalid" });
      expect(await findInstallations(owner.organization.id)).toEqual([]);
    });

    it("refuses an authorization code GitHub does not accept", async () => {
      const { owner, request } = await setup();

      const response = await request("/v1/github/installations", {
        method: "POST",
        token: owner.token,
        body: { data: { installationId: String(github.installationId), code: "not-a-github-code", state: installStateFor(owner) } }
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "github_authorization_refused" });
    });

    it("refuses an installation GitHub does not list for the user", async () => {
      const { owner, request, findInstallations } = await setup();

      const response = await request("/v1/github/installations", {
        method: "POST",
        token: owner.token,
        body: { data: { installationId: createGithubInstallationId(), code: FAKE_GITHUB_OAUTH_CODE, state: installStateFor(owner) } }
      });

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "github_installation_forbidden" });
      expect(await findInstallations(owner.organization.id)).toEqual([]);
    });

    it("refuses an installation covering repositories the user cannot read on GitHub", async () => {
      const { owner, request, findInstallations } = await setup();
      const readableRepository = createFakeRepository({ isPrivate: true });
      createFakeRepository({ isPrivate: true });

      const response = await request("/v1/github/installations", {
        method: "POST",
        token: owner.token,
        body: { data: { installationId: String(github.installationId), code: github.addCollaborator([readableRepository]), state: installStateFor(owner) } }
      });

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "github_installation_forbidden" });
      expect(await findInstallations(owner.organization.id)).toEqual([]);
    });

    it("leaves out an installation covering repositories the user cannot read on GitHub", async () => {
      const { owner, request } = await setup();
      const readableRepository = createFakeRepository({ isPrivate: true });
      createFakeRepository({ isPrivate: true });

      const response = await request("/v1/github/authorizations", {
        method: "POST",
        token: owner.token,
        body: { data: { code: github.addCollaborator([readableRepository]), state: installStateFor(owner) } }
      });

      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({ data: { installations: [] } });
    });

    it("connects an installation whose every repository the user can read, picked after GitHub's authorization screen", async () => {
      const { owner, request, findInstallations } = await setup();
      createFakeRepository({ isPrivate: true });

      const authorizeUrlResponse = await request("/v1/github/authorize-urls", { method: "POST", token: owner.token });
      const { data } = (await authorizeUrlResponse.json()) as GithubAuthorizeUrlResponse;
      const callback = await followAuthorizeScreen(data.url);
      const authorizationResponse = await request("/v1/github/authorizations", { method: "POST", token: owner.token, body: { data: callback } });
      const { data: authorization } = (await authorizationResponse.json()) as GithubAuthorizationResponse;
      const response = await request("/v1/github/installations", {
        method: "POST",
        token: owner.token,
        body: { data: { choice: authorization.installations[0]?.choice } }
      });

      const authorizeUrl = new URL(data.url);
      expect(authorizeUrlResponse.status).toBe(201);
      expect(`${authorizeUrl.origin}${authorizeUrl.pathname}`).toBe(`${github.url}/login/oauth/authorize`);
      expect(authorizeUrl.searchParams.get("client_id")).toBe("functional-client-id");
      expect(authorizationResponse.status).toBe(201);
      expect(authorization.installations).toEqual([
        { accountLogin: github.accountLogin, accountType: "Organization", connectedId: null, choice: expect.any(String) }
      ]);
      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({ data: { id: expect.any(String), accountLogin: github.accountLogin, accountType: "Organization" } });
      expect(await findInstallations(owner.organization.id)).toEqual([
        expect.objectContaining({ installationId: String(github.installationId), userId: owner.user.id, removedAt: null })
      ]);
    });

    it("marks an installation the organization already connected", async () => {
      const { owner, request } = await setup();
      const connected = await seedGithubInstallation({
        organizationId: owner.organization.id,
        installationId: String(github.installationId),
        accountLogin: github.accountLogin
      });

      const response = await request("/v1/github/authorizations", {
        method: "POST",
        token: owner.token,
        body: { data: { code: FAKE_GITHUB_OAUTH_CODE, state: installStateFor(owner) } }
      });

      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({ data: { installations: [expect.objectContaining({ connectedId: connected.id })] } });
    });

    it("refuses an installation choice made by another user", async () => {
      const { owner, signUp, request, findInstallations } = await setup();
      const someoneElse = await signUp();
      const authorization = await request("/v1/github/authorizations", {
        method: "POST",
        token: someoneElse.token,
        body: { data: { code: FAKE_GITHUB_OAUTH_CODE, state: installStateFor(someoneElse) } }
      });
      const { data } = (await authorization.json()) as GithubAuthorizationResponse;

      const response = await request("/v1/github/installations", {
        method: "POST",
        token: owner.token,
        body: { data: { choice: data.installations[0]?.choice } }
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "github_install_state_invalid" });
      expect(await findInstallations(owner.organization.id)).toEqual([]);
    });

    it("lists the GitHub accounts connected to the organization", async () => {
      const { owner, signUp, request } = await setup();
      const neighbour = await signUp();
      const connected = await seedGithubInstallation({ organizationId: owner.organization.id, accountLogin: "acme" });
      await seedGithubInstallation({ organizationId: owner.organization.id, removedAt: new Date() });
      await seedGithubInstallation({ organizationId: neighbour.organization.id });

      const response = await request("/v1/github/installations", { token: owner.token });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        data: { isConfigured: true, installations: [{ id: connected.id, accountLogin: "acme", accountType: "Organization" }] }
      });
    });

    it("lists the repositories a connected installation lets Console read", async () => {
      const { owner, request, connectFakeInstallation } = await setup();
      const installation = await connectFakeInstallation(owner);
      const privateRepository = createFakeRepository({ isPrivate: true });
      const publicRepository = createFakeRepository();

      const response = await request(`/v1/github/installations/${installation.id}/repositories`, { token: owner.token });

      expect(response.status).toBe(200);
      expect(((await response.json()) as ListGithubRepositoriesResponse).data).toEqual(
        expect.arrayContaining([
          { name: privateRepository, isPrivate: true, defaultBranch: "main" },
          { name: publicRepository, isPrivate: false, defaultBranch: "main" }
        ])
      );
    });

    it("answers 404 for the repositories of an installation connected to another organization", async () => {
      const { owner, signUp, request, connectFakeInstallation } = await setup();
      const neighbour = await signUp();
      const neighboursInstallation = await connectFakeInstallation(neighbour);

      const response = await request(`/v1/github/installations/${neighboursInstallation.id}/repositories`, { token: owner.token });

      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: "github_installation_not_found" });
    });
  });

  describe("POST /v1/app-repositories/preview", () => {
    it("reads a private repository through the organization's installation", async () => {
      const { owner, request, connectFakeInstallation } = await setup();
      const installation = await connectFakeInstallation(owner);
      const repository = createFakeRepository({ isPrivate: true });
      github.commit(repository, { "README.md": "Staging\n" }, "Start staging", "staging");

      const response = await request("/v1/app-repositories/preview", {
        method: "POST",
        token: owner.token,
        body: { data: { repository: `https://github.com/${repository}`, githubInstallationId: installation.id } }
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        data: {
          repository,
          isPrivate: true,
          defaultBranch: "main",
          branches: ["main", "staging"],
          preset: { id: "nextjs", label: "Next.js" },
          readiness: [
            { code: "node_no_lockfile", severity: "warning", message: expect.stringContaining("package-lock.json") },
            { code: "node_no_start", severity: "warning", message: expect.stringContaining("no start script") }
          ],
          suggestedName: repository.split("/")[1]
        }
      });
    });

    it("answers a private repository read without an installation like a missing one", async () => {
      const { owner, request } = await setup();
      const repository = createFakeRepository({ isPrivate: true });

      const response = await request("/v1/app-repositories/preview", { method: "POST", token: owner.token, body: { data: { repository } } });

      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: "app_repository_not_found" });
    });

    it.each([
      {
        githubStatus: 403,
        status: 403,
        code: "github_access_refused",
        message: "GitHub refused to let Console read this repository. Its owner may limit which apps and tokens can read it."
      },
      {
        githubStatus: 500,
        status: 503,
        code: "github_unavailable",
        message: "GitHub could not be read right now (it answered with status 500). Try again in a few minutes."
      }
    ])("tells why GitHub would not serve the repository when it answers $githubStatus", async ({ githubStatus, status, code, message }) => {
      const { owner, request } = await setup();
      const repository = createFakeRepository();
      nock(github.url, { allowUnmocked: true }).get(`/repos/${repository}/contents`).query(true).reply(githubStatus, { message: "Refused" });

      const response = await request("/v1/app-repositories/preview", { method: "POST", token: owner.token, body: { data: { repository } } });

      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ code, message });
    });

    it("detects the framework of the root directory of a monorepo", async () => {
      const { owner, request } = await setup();
      const repository = createFakeRepository({ files: MONOREPO });

      const response = await request("/v1/app-repositories/preview", {
        method: "POST",
        token: owner.token,
        body: { data: { repository, rootDirectory: "./apps/web/" } }
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ data: { repository, preset: { id: "astro", label: "Astro" } } });
    });

    it("answers 400 for a root directory the default branch does not have", async () => {
      const { owner, request } = await setup();
      const repository = createFakeRepository({ files: MONOREPO });

      const response = await request("/v1/app-repositories/preview", {
        method: "POST",
        token: owner.token,
        body: { data: { repository, rootDirectory: "apps/api" } }
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "app_root_directory_not_found", message: "Directory apps/api was not found on branch main" });
    });

    it.each(["../secrets", "apps/../..", "/etc", "apps\\web", "apps/web\u0000"])(
      "answers 400 for the root directory %j, which could leave the repository",
      async rootDirectory => {
        const { owner, request } = await setup();
        const repository = createFakeRepository({ files: MONOREPO });

        const response = await request("/v1/app-repositories/preview", {
          method: "POST",
          token: owner.token,
          body: { data: { repository, rootDirectory } }
        });

        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ code: "validation_error", data: [expect.objectContaining({ path: ["data", "rootDirectory"] })] });
      }
    );

    it("answers 400 for something that names no GitHub repository", async () => {
      const { owner, request } = await setup();

      const response = await request("/v1/app-repositories/preview", {
        method: "POST",
        token: owner.token,
        body: { data: { repository: "not a repository" } }
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "app_repository_invalid" });
    });

    it("refuses a user who spent their hourly share of Console's GitHub token, still answering repeated previews and other users", async () => {
      const { owner, signUp, request } = await setup();
      const preview = (member: Member, repository: string) =>
        request("/v1/app-repositories/preview", { method: "POST", token: member.token, body: { data: { repository } } });
      const requestsPerPreview = 4;
      const spendingRepositories = Array.from({ length: PAT_REQUESTS_PER_USER / requestsPerPreview }, () => createFakeRepository());
      const statuses: number[] = [];
      for (const repository of spendingRepositories) statuses.push((await preview(owner, repository)).status);

      const refused = await preview(owner, createFakeRepository());
      const repeated = await preview(owner, spendingRepositories[0]);
      const otherUser = await preview(await signUp(), createFakeRepository());

      expect(statuses).toEqual(spendingRepositories.map(() => 200));
      expect(refused.status).toBe(429);
      expect(await refused.json()).toMatchObject({ code: "github_budget_exceeded" });
      expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(3500);
      expect(repeated.status).toBe(200);
      expect(otherUser.status).toBe(200);
    });
  });

  describe("POST /v1/apps", () => {
    it("builds a private repository and deploys it once its build reports back", async () => {
      const { owner, request, reportLogs, reportResult, connectFakeInstallation, servePushedImage, waitForProduction } = await setup();
      const installation = await connectFakeInstallation(owner);
      const repository = createFakeRepository({ isPrivate: true });
      const url = faker.internet.url();

      const created = await request("/v1/apps", {
        method: "POST",
        token: owner.token,
        body: { data: { name: "web", repository, githubInstallationId: installation.id, env: { NEXT_PUBLIC_API_URL: "https://api.example.com" } } }
      });
      const { data: createdApp } = (await created.json()) as AppResponse;
      const buildId = createdApp.latestBuild?.id ?? "";
      runtime.serve(createdApp.id, { state: "ready", url });
      const digest = servePushedImage(createdApp.id, buildId);
      await expectJobCompleted(JOB, { data: { buildId, step: "start" } });
      const buildEnv = runtime.runOf(buildId)?.env;
      const token = runtime.reportTokenOf(buildId) ?? "";
      const logsResponse = await reportLogs(buildId, { offset: 0, chunk: "Building with Cloud Native Buildpacks\n", token });
      const resultResponse = await reportResult(buildId, { status: "succeeded", digest, token });
      await waitForProduction(createdApp.id, buildId, owner.token);

      expect(created.status).toBe(201);
      expect(createdApp).toMatchObject({
        name: "web",
        repository,
        repositoryAccess: "installation",
        productionBranch: "main",
        preset: "nextjs",
        port: 8080,
        productionUrl: null,
        latestBuild: { id: buildId, trigger: "import", status: "queued", branch: "main" }
      });
      expect([logsResponse.status, resultResponse.status]).toEqual([204, 204]);
      expect(buildEnv).toMatchObject({ CONSOLE_APP_ENV: `NEXT_PUBLIC_API_URL:${Buffer.from("https://api.example.com").toString("base64")}` });
      expect(buildEnv).not.toHaveProperty("NEXT_PUBLIC_API_URL");
      expect(runtime.releasesOf(createdApp.id)).toEqual([{ image: `${REGISTRY_HOST}/apps/${createdApp.id}@${digest}`, credentials: undefined }]);
      expect(await readApp(createdApp.id, owner.token)).toMatchObject({
        productionUrl: url,
        productionDeploymentId: expect.stringMatching(/^\d+$/),
        latestBuild: { id: buildId, status: "ready", hasImage: true, isProduction: true, error: null }
      });
      expect(await readBuild(createdApp.id, buildId, owner.token)).toMatchObject({ logs: "Building with Cloud Native Buildpacks\n", status: "ready" });
    });

    it("builds the root directory of a monorepo", async () => {
      const { owner, request, findApp } = await setup();
      const repository = createFakeRepository({ files: MONOREPO });

      const created = await request("/v1/apps", {
        method: "POST",
        token: owner.token,
        body: { data: { name: "web", repository, rootDirectory: "apps//web/" } }
      });
      const { data: createdApp } = (await created.json()) as AppResponse;
      const buildId = createdApp.latestBuild?.id ?? "";
      await expectJobCompleted(JOB, { data: { buildId, step: "start" } });

      expect(created.status).toBe(201);
      expect(createdApp).toMatchObject({ rootDirectory: "apps/web", preset: "astro" });
      expect(await findApp(createdApp.id)).toMatchObject({ rootDirectory: "apps/web" });
      expect(runtime.runOf(buildId)?.env).toMatchObject({ CONSOLE_APP_DIR: "apps/web" });
    });

    it("files the repository root for an app that names no root directory", async () => {
      const { owner, request, findApp } = await setup();
      const repository = createFakeRepository();

      const created = await request("/v1/apps", { method: "POST", token: owner.token, body: { data: { name: "web", repository, rootDirectory: "" } } });
      const { data: createdApp } = (await created.json()) as AppResponse;

      expect(created.status).toBe(201);
      expect(createdApp).toMatchObject({
        rootDirectory: null,
        preset: "nextjs",
        readiness: [expect.objectContaining({ code: "node_no_lockfile" }), expect.objectContaining({ code: "node_no_start" })]
      });
      expect(await findApp(createdApp.id)).toMatchObject({ rootDirectory: null });
    });

    it.each([
      { reason: "the branch does not have", rootDirectory: "apps/api", code: "app_root_directory_not_found" },
      { reason: "climbs out of the repository", rootDirectory: "apps/web/../../..", code: "validation_error" },
      { reason: "is over 256 characters long", rootDirectory: "a".repeat(257), code: "validation_error" }
    ])("answers 400 and files nothing for a root directory that $reason", async ({ rootDirectory, code }) => {
      const { owner, request, findAppsOf } = await setup();
      const repository = createFakeRepository({ files: MONOREPO });

      const response = await request("/v1/apps", { method: "POST", token: owner.token, body: { data: { name: "web", repository, rootDirectory } } });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code });
      expect(await findAppsOf(owner.organization.id)).toEqual([]);
    });

    it("answers 402 with the deployment refusal and files nothing when the owner cannot fund the first build", async () => {
      const { owner, request, findAppsOf } = await setup();
      runtime.makeUnfunded(owner.user.id);
      const repository = createFakeRepository();

      const response = await request("/v1/apps", { method: "POST", token: owner.token, body: { data: { name: "web", repository } } });

      expect(response.status).toBe(402);
      expect(await response.json()).toMatchObject({ message: UNFUNDED_MESSAGE, code: "insufficient_balance" });
      expect(await findAppsOf(owner.organization.id)).toEqual([]);
    });

    it("answers a private repository named without an installation like a missing one", async () => {
      const { owner, request, findAppsOf } = await setup();
      const repository = createFakeRepository({ isPrivate: true });

      const response = await request("/v1/apps", { method: "POST", token: owner.token, body: { data: { name: "web", repository } } });

      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: "app_repository_not_found" });
      expect(await findAppsOf(owner.organization.id)).toEqual([]);
    });

    it("answers 400 for a branch the repository does not have", async () => {
      const { owner, request, findAppsOf } = await setup();
      const repository = createFakeRepository();

      const response = await request("/v1/apps", { method: "POST", token: owner.token, body: { data: { name: "web", repository, branch: "release" } } });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "app_branch_not_found" });
      expect(await findAppsOf(owner.organization.id)).toEqual([]);
    });

    it("answers 404 for an installation connected to another organization", async () => {
      const { owner, signUp, request } = await setup();
      const neighbour = await signUp();
      const neighboursInstallation = await connectFakeInstallationOf(neighbour.organization.id);
      const repository = createFakeRepository({ isPrivate: true });

      const response = await request("/v1/apps", {
        method: "POST",
        token: owner.token,
        body: { data: { name: "web", repository, githubInstallationId: neighboursInstallation.id } }
      });

      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: "github_installation_not_found" });
    });
  });

  describe("POST /v1/app-builds/{buildId}/logs", () => {
    it("stores each part of the log once, however often the build sends it", async () => {
      const { owner, reportLogs, seedBuildingBuild, findBuild } = await setup();
      const { build, token } = await seedBuildingBuild(owner);

      const responses = [
        await reportLogs(build.id, { offset: 0, chunk: "Fetching\n", token }),
        await reportLogs(build.id, { offset: 0, chunk: "Fetching\n", token }),
        await reportLogs(build.id, { offset: 9, chunk: "Building\n", token })
      ];

      expect(responses.map(({ status }) => status)).toEqual([204, 204, 204]);
      expect(await findBuild(build.id)).toMatchObject({ logs: "Fetching\nBuilding\n", logsReceivedBytes: 18 });
    });

    it("takes an empty part at the end of the stored log as a sign the build is still working", async () => {
      const { owner, reportLogs, seedBuildingBuild, findBuild } = await setup();
      const silentSince = new Date(Date.now() - 120_000);
      const { build, token } = await seedBuildingBuild(owner, { logs: "Fetching\n", logsReceivedBytes: 9, updatedAt: silentSince });

      const response = await reportLogs(build.id, { offset: 9, chunk: "", token });

      expect(response.status).toBe(204);
      const heard = await findBuild(build.id);
      expect(heard).toMatchObject({ logs: "Fetching\n", logsReceivedBytes: 9 });
      expect(heard.updatedAt.getTime()).toBeGreaterThan(silentSince.getTime());
    });

    it("answers 409 for a part that starts past the end of the stored log", async () => {
      const { owner, reportLogs, seedBuildingBuild, findBuild } = await setup();
      const { build, token } = await seedBuildingBuild(owner);

      const response = await reportLogs(build.id, { offset: 64, chunk: "Building\n", token });

      expect(response.status).toBe(409);
      expect(await findBuild(build.id)).toMatchObject({ logs: "", logsReceivedBytes: 0 });
    });
  });

  describe("POST /v1/app-builds/{buildId}/result", () => {
    it("fails a build whose runner reports a failure and stops its lease", async () => {
      const { owner, reportResult, seedBuildingBuild, findBuild } = await setup();
      const { build, token } = await seedBuildingBuild(owner);

      const response = await reportResult(build.id, { status: "failed", token });

      expect(response.status).toBe(204);
      expect(await findBuild(build.id)).toMatchObject({ status: "failed", error: BUILD_FAILED_MESSAGE, finishedAt: expect.any(Date) });
      expect(runtime.hasStoppedBuild(buildRefOf(build.id))).toBe(true);
    });

    it("fails a build that reports success without an image in the registry", async () => {
      const { owner, reportResult, seedBuildingBuild, findBuild } = await setup();
      const { app: builtApp, build, token } = await seedBuildingBuild(owner);
      nock(`http://${REGISTRY_HOST}`).get(`/v2/apps/${builtApp.id}/manifests/${build.id}`).reply(404);

      const response = await reportResult(build.id, { status: "succeeded", digest: createDigest(), token });

      expect(response.status).toBe(204);
      expect(await findBuild(build.id)).toMatchObject({ status: "failed", error: NO_IMAGE_MESSAGE, image: null });
    });

    it("fails a free trial's build whose image is over the trial's image limit, without deploying it, and stops its lease", async () => {
      const { owner, reportResult, seedBuildingBuild, servePushedImage, findBuild } = await setup();
      await seedOrganizationWallet({ organizationId: owner.organization.id, isTrialing: true });
      const { app: builtApp, build, token } = await seedBuildingBuild(owner);
      const digest = servePushedImage(builtApp.id, build.id, { layerBytes: 2.5 * GB - CONFIG_BYTES });

      const response = await reportResult(build.id, { status: "succeeded", digest, token });

      expect(response.status).toBe(204);
      expect(await findBuild(build.id)).toMatchObject({
        status: "failed",
        image: null,
        error:
          "The image this build pushed is 2.5 GB, over the 2 GB image limit of a free trial. Make the image smaller, or add credits to your account to raise the limit to 10 GB."
      });
      expect(runtime.releasesOf(builtApp.id)).toEqual([]);
      expect(runtime.hasStoppedBuild(buildRefOf(build.id))).toBe(true);
    });

    it("fails a build whose image the registry cannot account for blob by blob, without deploying it", async () => {
      const { owner, reportResult, seedBuildingBuild, findBuild } = await setup();
      const { app: builtApp, build, token } = await seedBuildingBuild(owner);
      const [digest, configDigest, layerDigest] = [createDigest(), createDigest(), createDigest()];
      const registry = nock(`http://${REGISTRY_HOST}`);
      registry
        .get(`/v2/apps/${builtApp.id}/manifests/${build.id}`)
        .reply(
          200,
          { config: { digest: configDigest, size: 1 }, layers: [{ digest: layerDigest, size: 1 }] },
          { "Docker-Content-Digest": digest, "Content-Type": "application/vnd.oci.image.manifest.v1+json" }
        );
      registry.head(`/v2/apps/${builtApp.id}/blobs/${configDigest}`).reply(200, undefined, { "Content-Length": "1000" });
      registry.head(`/v2/apps/${builtApp.id}/blobs/${layerDigest}`).reply(503);

      const response = await reportResult(build.id, { status: "succeeded", digest, token });

      expect(response.status).toBe(204);
      expect(await findBuild(build.id)).toMatchObject({ status: "failed", image: null, error: IMAGE_SIZE_UNKNOWN_MESSAGE });
      expect(runtime.releasesOf(builtApp.id)).toEqual([]);
    });

    it("deploys an image over the trial's image limit for an App whose wallet is not on a trial", async () => {
      const { owner, reportResult, seedBuildingBuild, servePushedImage, findBuild } = await setup();
      await seedOrganizationWallet({ organizationId: owner.organization.id, isTrialing: false });
      const { app: builtApp, build, token } = await seedBuildingBuild(owner);
      const digest = servePushedImage(builtApp.id, build.id, { layerBytes: 2.5 * GB });

      const response = await reportResult(build.id, { status: "succeeded", digest, token });

      expect(response.status).toBe(204);
      expect(await findBuild(build.id)).toMatchObject({ status: "deploying", image: `${REGISTRY_HOST}/apps/${builtApp.id}@${digest}`, error: null });
    });

    it("fails a build whose tag resolves to another image than the one it reports pushing, without deploying it, and stops its lease", async () => {
      const { owner, reportResult, seedBuildingBuild, servePushedImage, findBuild } = await setup();
      const { app: builtApp, build, token } = await seedBuildingBuild(owner);
      servePushedImage(builtApp.id, build.id);

      const response = await reportResult(build.id, { status: "succeeded", digest: createDigest(), token });

      expect(response.status).toBe(204);
      expect(await findBuild(build.id)).toMatchObject({ status: "failed", image: null, error: UNBOUND_IMAGE_MESSAGE });
      expect(runtime.releasesOf(builtApp.id)).toEqual([]);
      expect(runtime.hasStoppedBuild(buildRefOf(build.id))).toBe(true);
    });

    it("fails a build that reports success without the digest it pushed", async () => {
      const { owner, reportResult, seedBuildingBuild, findBuild } = await setup();
      const { app: builtApp, build, token } = await seedBuildingBuild(owner);

      const response = await reportResult(build.id, { status: "succeeded", token });

      expect(response.status).toBe(204);
      expect(await findBuild(build.id)).toMatchObject({ status: "failed", image: null, error: UNBOUND_IMAGE_MESSAGE });
      expect(runtime.releasesOf(builtApp.id)).toEqual([]);
    });

    it("refuses a result whose digest is not a sha256 digest, leaving the build as it was", async () => {
      const { owner, reportResult, seedBuildingBuild, findBuild } = await setup();
      const { build, token } = await seedBuildingBuild(owner);

      const response = await reportResult(build.id, { status: "succeeded", digest: "sha256:not-a-digest", token });

      expect(response.status).toBe(400);
      expect(await findBuild(build.id)).toEqual(build);
    });

    it("ignores the result of a build that already ended", async () => {
      const { owner, reportResult, seedBuildingBuild, findBuild } = await setup();
      const { build, token } = await seedBuildingBuild(owner, { status: "cancelled" });

      const response = await reportResult(build.id, { status: "succeeded", token });

      expect(response.status).toBe(204);
      expect(await findBuild(build.id)).toEqual(build);
    });
  });

  describe.each([
    {
      report: "logs",
      send: (setupResult: Setup, buildId: string, token?: string) => setupResult.reportLogs(buildId, { offset: 0, chunk: "Fetching\n", token })
    },
    { report: "result", send: (setupResult: Setup, buildId: string, token?: string) => setupResult.reportResult(buildId, { status: "failed", token }) }
  ])("POST /v1/app-builds/{buildId}/$report", ({ send }) => {
    it("refuses a report made with another build's token", async () => {
      const setupResult = await setup();
      const { build } = await setupResult.seedBuildingBuild(setupResult.owner);
      const { token: otherBuildsToken } = await setupResult.seedBuildingBuild(setupResult.owner);

      const response = await send(setupResult, build.id, otherBuildsToken);

      expect(response.status).toBe(401);
      expect(await setupResult.findBuild(build.id)).toEqual(build);
    });

    it("refuses a report made without a token", async () => {
      const setupResult = await setup();
      const { build } = await setupResult.seedBuildingBuild(setupResult.owner);

      const response = await send(setupResult, build.id);

      expect(response.status).toBe(401);
      expect(await setupResult.findBuild(build.id)).toEqual(build);
    });
  });

  describe("POST /v1/github/webhooks", () => {
    it("builds the pushed commit of every app following the production branch", async () => {
      const { owner, seedFollowingApp, findBuildsOf } = await setup();
      const { followingApp, repository } = await seedFollowingApp(owner);
      const sha = github.commit(repository, { "pages/about.js": "export default () => 'about';\n" }, "Add an about page");

      const response = await github.deliver("push", github.pushEventOf(repository, { sha, message: "Add an about page" }));

      expect(response.status).toBe(204);
      await expectJobCompleted(QueuePushedAppBuild[JOB_NAME], { data: { appId: followingApp.id } });
      expect(await findBuildsOf(followingApp.id)).toEqual([
        expect.objectContaining({ trigger: "push", branch: "main", commitSha: sha, commitMessage: "Add an about page", commitAuthor: "Ada Lovelace" })
      ]);
    });

    it("refuses a delivery whose signature does not hold and builds nothing", async () => {
      const { owner, seedFollowingApp, findBuildsOf } = await setup();
      const { followingApp, repository } = await seedFollowingApp(owner);
      const sha = github.commit(repository, { "pages/about.js": "export default () => 'about';\n" }, "Add an about page");

      const response = await github.deliver(
        "push",
        github.pushEventOf(repository, { sha, message: "Add an about page" }),
        faker.string.uuid(),
        "forged-secret"
      );

      expect(response.status).toBe(401);
      expect(await findBuildsOf(followingApp.id)).toEqual([]);
    });

    it("builds a redelivered push once", async () => {
      const { owner, seedFollowingApp, findBuildsOf } = await setup();
      const { followingApp, repository } = await seedFollowingApp(owner);
      const sha = github.commit(repository, { "pages/about.js": "export default () => 'about';\n" }, "Add an about page");
      const deliveryId = faker.string.uuid();

      const first = await github.deliver("push", github.pushEventOf(repository, { sha, message: "Add an about page" }), deliveryId);
      const redelivered = await github.deliver("push", github.pushEventOf(repository, { sha, message: "Add an about page" }), deliveryId);

      expect([first.status, redelivered.status]).toEqual([204, 204]);
      await expectJobCompleted(QueuePushedAppBuild[JOB_NAME], { data: { appId: followingApp.id } });
      expect(await findJobRows(QueuePushedAppBuild[JOB_NAME], { data: { appId: followingApp.id } })).toHaveLength(1);
      expect(await findBuildsOf(followingApp.id)).toHaveLength(1);
    });

    it("builds nothing for a commit that asks to skip CI", async () => {
      const { owner, seedFollowingApp, findBuildsOf } = await setup();
      const { followingApp, repository } = await seedFollowingApp(owner);
      const sha = github.commit(repository, { "README.md": "Docs\n" }, "Update the docs [skip ci]");

      const response = await github.deliver("push", github.pushEventOf(repository, { sha, message: "Update the docs [skip ci]" }));

      expect(response.status).toBe(204);
      expect(await findBuildsOf(followingApp.id)).toEqual([]);
    });

    it("builds nothing for a push to another branch than the production one", async () => {
      const { owner, seedFollowingApp, findBuildsOf } = await setup();
      const { followingApp, repository } = await seedFollowingApp(owner);
      const sha = github.commit(repository, { "README.md": "Preview\n" }, "Try something", "preview");

      const response = await github.deliver("push", github.pushEventOf(repository, { sha, message: "Try something", branch: "preview" }));

      expect(response.status).toBe(204);
      expect(await findBuildsOf(followingApp.id)).toEqual([]);
    });

    it("answers 400 to a delivery that names no event", async () => {
      const response = await fetch(`${apiUrl}/v1/github/webhooks`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });

      expect(response.status).toBe(400);
    });

    it("leaves the apps of a deleted installation disconnected", async () => {
      const { owner, request, findInstallations } = await setup();
      const installation = await seedGithubInstallation({ organizationId: owner.organization.id });
      const disconnectedApp = await seedOwnApp(owner, { githubInstallationId: installation.id });

      const response = await github.deliver("installation", { action: "deleted", installation: { id: Number(installation.installationId) } });

      expect(response.status).toBe(204);
      expect(await findInstallations(owner.organization.id)).toEqual([expect.objectContaining({ id: installation.id, removedAt: expect.any(Date) })]);
      expect(await readApp(disconnectedApp.id, owner.token)).toMatchObject({ repositoryAccess: "disconnected" });
      expect(await request("/v1/github/installations", { token: owner.token }).then(answer => answer.json())).toMatchObject({ data: { installations: [] } });
    });
  });

  describe("POST /v1/apps/{id}/builds/{buildId}/rollback", () => {
    it("points production back at an earlier build without building it again", async () => {
      const { owner, request, seedDeployedApp, waitForProduction, findApp } = await setup();
      const { deployedApp, earlier } = await seedDeployedApp(owner);
      runtime.serve(deployedApp.id, { state: "ready", url: deployedApp.productionUrl ?? "" });

      const response = await request(`/v1/apps/${deployedApp.id}/builds/${earlier.id}/rollback`, { method: "POST", token: owner.token });
      const { data: rollback } = (await response.json()) as AppBuildResponse;
      await waitForProduction(deployedApp.id, rollback.id, owner.token);

      expect(response.status).toBe(201);
      expect(rollback).toMatchObject({ trigger: "rollback", status: "deploying", commitSha: earlier.commitSha, hasImage: true, isProduction: false });
      expect(runtime.runOf(rollback.id)).toBeUndefined();
      expect(runtime.releasesOf(deployedApp.id)).toEqual([{ image: earlier.image, credentials: undefined }]);
      expect(await findApp(deployedApp.id)).toMatchObject({ productionBuildId: rollback.id, productionDeploymentRef: deployedApp.productionDeploymentRef });
    });

    it("answers 402 with the deployment refusal and queues no rollback when the owner cannot fund it", async () => {
      const { owner, request, seedDeployedApp, findBuildsOf, findApp } = await setup();
      const { deployedApp, earlier, live } = await seedDeployedApp(owner);
      runtime.makeUnfunded(owner.user.id);

      const response = await request(`/v1/apps/${deployedApp.id}/builds/${earlier.id}/rollback`, { method: "POST", token: owner.token });

      expect(response.status).toBe(402);
      expect(await response.json()).toMatchObject({ message: UNFUNDED_MESSAGE, code: "insufficient_balance" });
      expect((await findBuildsOf(deployedApp.id)).map(build => build.id).sort()).toEqual([earlier.id, live.id].sort());
      expect(await findApp(deployedApp.id)).toMatchObject({ productionBuildId: live.id });
    });

    it("refuses a build that never became ready", async () => {
      const { owner, request, seedDeployedApp } = await setup();
      const { deployedApp } = await seedDeployedApp(owner);
      const failed = await seedAppBuild({ appId: deployedApp.id, status: "failed" });

      const response = await request(`/v1/apps/${deployedApp.id}/builds/${failed.id}/rollback`, { method: "POST", token: owner.token });

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "app_build_not_deployable" });
    });

    it("refuses the build production already runs", async () => {
      const { owner, request, seedDeployedApp } = await setup();
      const { deployedApp, live } = await seedDeployedApp(owner);

      const response = await request(`/v1/apps/${deployedApp.id}/builds/${live.id}/rollback`, { method: "POST", token: owner.token });

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "app_build_already_live" });
    });
  });

  describe("POST /v1/apps/{id}/builds", () => {
    it("answers 402 with the deployment refusal and leaves the unfinished build running when the owner cannot fund a new one", async () => {
      const { owner, request, seedFollowingApp, findBuildsOf } = await setup();
      const { followingApp } = await seedFollowingApp(owner);
      const unfinished = await seedAppBuild({ appId: followingApp.id, status: "building" });
      runtime.makeUnfunded(owner.user.id);

      const response = await request(`/v1/apps/${followingApp.id}/builds`, { method: "POST", token: owner.token });

      expect(response.status).toBe(402);
      expect(await response.json()).toMatchObject({ message: UNFUNDED_MESSAGE, code: "insufficient_balance" });
      expect(await findBuildsOf(followingApp.id)).toEqual([expect.objectContaining({ id: unfinished.id, status: "building" })]);
    });

    it("builds the newest commit of the production branch and replaces the unfinished build", async () => {
      const { owner, request, seedFollowingApp, findBuild } = await setup();
      const { followingApp, repository } = await seedFollowingApp(owner);
      const unfinished = await seedAppBuild({ appId: followingApp.id, status: "queued" });
      const sha = github.commit(repository, { "pages/about.js": "export default () => 'about';\n" }, "Ship the about page");

      const response = await request(`/v1/apps/${followingApp.id}/builds`, { method: "POST", token: owner.token });

      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({
        data: expect.objectContaining({ trigger: "manual", status: "queued", branch: "main", commitSha: sha, commitMessage: "Ship the about page" })
      });
      expect(await findBuild(unfinished.id)).toMatchObject({ status: "cancelled", error: SUPERSEDED_MESSAGE });
    });
  });

  describe("DELETE /v1/apps/{id}", () => {
    it("closes what the app runs and deletes it with its builds", async () => {
      const { owner, request, seedBuildingBuild, findApp, findBuildsOf } = await setup();
      const { app: builtApp } = await seedBuildingBuild(owner);

      const response = await request(`/v1/apps/${builtApp.id}`, { method: "DELETE", token: owner.token });

      expect(response.status).toBe(204);
      expect(runtime.hasRemoved(builtApp.id)).toBe(true);
      expect(await findApp(builtApp.id)).toBeUndefined();
      expect(await findBuildsOf(builtApp.id)).toEqual([]);
    });
  });

  describe("reading apps", () => {
    it("lists the organization's apps newest first with their latest build", async () => {
      const { owner, signUp, request } = await setup();
      const neighbour = await signUp();
      const older = await seedOwnApp(owner, { createdAt: new Date(Date.now() - 60_000) });
      const newer = await seedOwnApp(owner, { createdAt: new Date() });
      await seedOwnApp(neighbour);
      const latestBuild = await seedAppBuild({ appId: newer.id, status: "building" });

      const response = await request("/v1/apps", { token: owner.token });
      const { data } = (await response.json()) as ListAppsResponse;

      expect(response.status).toBe(200);
      expect(data.map(({ id }) => id)).toEqual([newer.id, older.id]);
      expect(data.map(({ latestBuild: build }) => build?.id ?? null)).toEqual([latestBuild.id, null]);
      expect(data.map(({ repositoryAccess }) => repositoryAccess)).toEqual(["public", "public"]);
    });

    it("lists an app's builds newest first", async () => {
      const { owner, request } = await setup();
      const listedApp = await seedOwnApp(owner);
      const now = Date.now();
      const first = await seedAppBuild({ appId: listedApp.id, status: "failed", createdAt: new Date(now - 60_000) });
      const second = await seedAppBuild({ appId: listedApp.id, status: "ready", createdAt: new Date(now) });

      const response = await request(`/v1/apps/${listedApp.id}/builds`, { token: owner.token });
      const { data } = (await response.json()) as ListAppBuildsResponse;

      expect(response.status).toBe(200);
      expect(data.map(({ id, status }) => ({ id, status }))).toEqual([
        { id: second.id, status: "ready" },
        { id: first.id, status: "failed" }
      ]);
    });

    it("answers 404 for a build of another app", async () => {
      const { owner, request } = await setup();
      const [requestedApp, otherApp] = await Promise.all([seedOwnApp(owner), seedOwnApp(owner)]);
      const otherAppsBuild = await seedAppBuild({ appId: otherApp.id });

      const response = await request(`/v1/apps/${requestedApp.id}/builds/${otherAppsBuild.id}`, { token: owner.token });

      expect(response.status).toBe(404);
    });

    it.each([
      { method: "GET", path: "/v1/apps/{id}" },
      { method: "GET", path: "/v1/apps/{id}/builds" },
      { method: "GET", path: "/v1/apps/{id}/builds/{buildId}" },
      { method: "POST", path: "/v1/apps/{id}/builds" },
      { method: "POST", path: "/v1/apps/{id}/builds/{buildId}/rollback" },
      { method: "DELETE", path: "/v1/apps/{id}" }
    ])("answers $method $path with 404 to another organization", async ({ method, path }) => {
      const { owner, signUp, request, seedDeployedApp, findApp } = await setup();
      const outsider = await signUp();
      const { deployedApp, earlier } = await seedDeployedApp(owner);

      const response = await request(path.replace("{id}", deployedApp.id).replace("{buildId}", earlier.id), { method, token: outsider.token });

      expect(response.status).toBe(404);
      expect(await findApp(deployedApp.id)).toEqual(deployedApp);
    });
  });

  describe("GitHub reads in a team organization", () => {
    const READS: Array<{ name: string; readOf: (target: { installationId: string; repository: string }) => ReadRequest }> = [
      { name: "GET /v1/github/installations", readOf: () => ({ path: "/v1/github/installations" }) },
      {
        name: "GET /v1/github/installations/{id}/repositories",
        readOf: ({ installationId }) => ({ path: `/v1/github/installations/${installationId}/repositories` })
      },
      {
        name: "POST /v1/app-repositories/preview",
        readOf: ({ installationId, repository }) => ({
          path: "/v1/app-repositories/preview",
          method: "POST",
          body: { data: { repository, githubInstallationId: installationId } }
        })
      }
    ];
    const REFUSED_CALLERS = ["viewer", "memberWithoutGrants", "narrowedProjectKey"] as const;
    const IMPORTING_CALLERS = ["owner", "memberOfWritableProject"] as const;

    describe.each(READS)("$name", ({ readOf }) => {
      it.each(REFUSED_CALLERS)("refuses a %s, who cannot import into any project", async caller => {
        const { request, seedTeamWithPrivateRepository } = await setup();
        const { credentials, ...target } = await seedTeamWithPrivateRepository();
        const { path, ...init } = readOf(target);

        const response = await request(path, { ...init, headers: credentials[caller] });

        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ code: "app_import_forbidden" });
      });

      it.each(IMPORTING_CALLERS)("answers a %s, who can import into a project", async caller => {
        const { request, seedTeamWithPrivateRepository } = await setup();
        const { credentials, ...target } = await seedTeamWithPrivateRepository();
        const { path, ...init } = readOf(target);

        const response = await request(path, { ...init, headers: credentials[caller] });

        expect(response.status).toBe(200);
      });
    });
  });

  type Setup = Awaited<ReturnType<typeof setup>>;

  function configureGitDeployments(githubUrl: string, callbackBaseUrl: string) {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" }
    });

    Object.assign(process.env, {
      GIT_DEPLOYMENTS_REGISTRY_HOST: REGISTRY_HOST,
      GIT_DEPLOYMENTS_REGISTRY_INSECURE: "true",
      GIT_DEPLOYMENTS_CALLBACK_BASE_URL: callbackBaseUrl,
      GITHUB_API_URL: githubUrl,
      GITHUB_WEB_URL: githubUrl,
      GITHUB_APP_ID: "1",
      GITHUB_APP_SLUG: GITHUB_APP_SLUG,
      GITHUB_APP_PRIVATE_KEY: privateKey,
      GITHUB_APP_CLIENT_ID: "functional-client-id",
      GITHUB_APP_CLIENT_SECRET: GITHUB_APP_CLIENT_SECRET,
      GITHUB_APP_WEBHOOK_SECRET: WEBHOOK_SECRET,
      GITHUB_PAT: "functional-console-pat",
      GIT_DEPLOYMENTS_GITHUB_PAT_USER_REQUESTS_PER_HOUR: String(PAT_REQUESTS_PER_USER)
    });
  }

  async function startApiServer() {
    return await new Promise<{ server: ServerType; url: string }>(resolve => {
      const started = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, ({ port }) => resolve({ server: started, url: `http://127.0.0.1:${port}` }));
    });
  }

  async function followInstallScreen(url: string) {
    const screen = await (await fetch(url)).text();
    const callback = new URL(/href="([^"]+)"/.exec(screen)?.[1] ?? WEB_URL);

    return {
      installationId: callback.searchParams.get("installation_id"),
      code: callback.searchParams.get("code"),
      state: callback.searchParams.get("state")
    };
  }

  async function followAuthorizeScreen(url: string) {
    const screen = await (await fetch(url)).text();
    const callback = new URL(/href="([^"]+)"/.exec(screen)?.[1] ?? WEB_URL);

    return { code: callback.searchParams.get("code"), state: callback.searchParams.get("state") };
  }

  function installStateFor({ user, organization }: { user: { id: string }; organization: { id: string } }) {
    return signInstallState(GITHUB_APP_CLIENT_SECRET, { userId: user.id, organizationId: organization.id, expiresAt: Date.now() + 60_000 });
  }

  function createDigest() {
    return `sha256:${faker.string.hexadecimal({ length: 64, casing: "lower", prefix: "" })}`;
  }

  function createFakeRepository({ isPrivate = false, files = NEXT_APP }: { isPrivate?: boolean; files?: Record<string, string> } = {}) {
    const repository = `${github.accountLogin}/${faker.string.alphanumeric({ length: 12, casing: "lower" })}`;
    github.createRepository(repository, files, { isPrivate });

    return repository;
  }

  async function connectFakeInstallationOf(organizationId: string) {
    return await seedGithubInstallation({ organizationId, installationId: String(github.installationId), accountLogin: github.accountLogin });
  }

  async function seedOwnApp({ user, organization, projectId }: Member, overrides: Partial<Parameters<typeof seedApp>[0]> = {}) {
    return await seedApp({ organizationId: organization.id, projectId, userId: user.id, ...overrides });
  }

  async function readApp(appId: string, token: string) {
    const response = await fetch(`${apiUrl}/v1/apps/${appId}`, { headers: { authorization: `Bearer ${token}` } });

    return ((await response.json()) as AppResponse).data;
  }

  async function readBuild(appId: string, buildId: string, token: string) {
    const response = await fetch(`${apiUrl}/v1/apps/${appId}/builds/${buildId}`, { headers: { authorization: `Bearer ${token}` } });

    return ((await response.json()) as AppBuildWithLogsResponse).data;
  }

  function createExternalUser() {
    return { userId: `auth0|${faker.string.alphanumeric(24)}`, username: `user-${faker.string.alphanumeric(12)}`, emailVerified: true };
  }

  async function seedApiKey(input: { userId: string; organizationId: string; projectId: string }) {
    const generator = container.resolve(ApiKeyGeneratorService);
    const secret = generator.generateApiKey();
    await container.resolve(ApiKeyRepository).create({
      ...input,
      name: faker.word.noun(),
      hashedKey: generator.hashApiKeySha256(secret),
      keyFormat: generator.obfuscateApiKey(secret)
    });

    return secret;
  }

  type ReadRequest = { path: string; method?: string; body?: unknown };

  type Member = { user: UserOutput; organization: { id: string }; projectId: string | null; token: string };

  async function setup(input: { gitDeploymentsOn?: boolean } = {}) {
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const appsTable = resolveTable("Apps");
    const appBuildsTable = resolveTable("AppBuilds");
    const installationsTable = resolveTable("GithubInstallations");
    const tokens = new Map<string, string>();
    vi.spyOn(container.resolve(UserAuthTokenService), "getValidUserId").mockImplementation(
      async header => tokens.get(header.replace(/^Bearer +/i, "")) ?? null
    );
    vi.spyOn(container.resolve(FeatureFlagsService), "isEnabled").mockImplementation(
      flag => flag !== FeatureFlags.GIT_DEPLOYMENTS || (input.gitDeploymentsOn ?? true)
    );

    async function signUp(): Promise<Member> {
      const user = await seedUser(createExternalUser());
      const organization = await fileIntoPersonalOrganization(user);
      const project = await container.resolve(ProjectRepository).findDefaultByOrganizationId(organization.id);
      const token = faker.string.alphanumeric(40);
      tokens.set(token, user.userId ?? "");

      return { user, organization, projectId: project?.id ?? null, token };
    }

    async function request(path: string, init: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {}) {
      return await fetch(`${apiUrl}${path}`, {
        method: init.method ?? "GET",
        headers: { "content-type": "application/json", ...(init.token && { authorization: `Bearer ${init.token}` }), ...init.headers },
        body: init.body === undefined ? undefined : JSON.stringify(init.body)
      });
    }

    async function reportLogs(buildId: string, { offset, chunk, token }: { offset: number; chunk: string; token?: string }) {
      return await fetch(`${apiUrl}/v1/app-builds/${buildId}/logs?offset=${offset}`, {
        method: "POST",
        headers: { "content-type": "text/plain", ...(token && { "x-console-build-token": token }) },
        body: chunk
      });
    }

    async function reportResult(buildId: string, { status, digest, token }: { status: "succeeded" | "failed"; digest?: string; token?: string }) {
      return await fetch(`${apiUrl}/v1/app-builds/${buildId}/result`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(token && { "x-console-build-token": token }) },
        body: JSON.stringify({ status, digest })
      });
    }

    async function connectFakeInstallation(member: Member) {
      return await connectFakeInstallationOf(member.organization.id);
    }

    async function seedTeamWithPrivateRepository() {
      const { user: teamOwner, organization } = await seedOrganizationWithOwner({ user: createExternalUser() });
      const [writableProject, viewedProject, unreachableProject] = await Promise.all(
        Array.from({ length: 3 }, () => seedProject({ organizationId: organization.id, createdByUserId: teamOwner.id }))
      );
      const [viewer, memberWithoutGrants, memberOfWritableProject] = await Promise.all(Array.from({ length: 3 }, () => seedUser(createExternalUser())));
      await Promise.all([
        seedOrganizationMember({ organizationId: organization.id, userId: viewer.id, role: "viewer" }),
        seedOrganizationMember({ organizationId: organization.id, userId: memberWithoutGrants.id, role: "member" }),
        seedOrganizationMember({ organizationId: organization.id, userId: memberOfWritableProject.id, role: "member" })
      ]);
      await Promise.all([
        seedProjectMember({ organizationId: organization.id, projectId: viewedProject.id, userId: viewer.id, role: "viewer" }),
        seedProjectMember({ organizationId: organization.id, projectId: writableProject.id, userId: memberOfWritableProject.id, role: "member" })
      ]);
      const narrowedProjectKey = await seedApiKey({ userId: memberWithoutGrants.id, organizationId: organization.id, projectId: unreachableProject.id });
      const installation = await connectFakeInstallationOf(organization.id);
      const sessionOf = (user: UserOutput) => {
        const token = faker.string.alphanumeric(40);
        tokens.set(token, user.userId ?? "");

        return { authorization: `Bearer ${token}`, "x-organization-id": organization.id };
      };

      return {
        installationId: installation.id,
        repository: createFakeRepository({ isPrivate: true }),
        credentials: {
          owner: sessionOf(teamOwner),
          viewer: sessionOf(viewer),
          memberWithoutGrants: sessionOf(memberWithoutGrants),
          memberOfWritableProject: sessionOf(memberOfWritableProject),
          narrowedProjectKey: { "x-api-key": narrowedProjectKey }
        }
      };
    }

    async function seedBuildingBuild(member: Member, overrides: Partial<Parameters<typeof seedAppBuild>[0]> = {}) {
      const builtApp = await seedOwnApp(member);
      const { token, hash } = mintReportToken();
      const buildId = faker.string.uuid();
      const build = await seedAppBuild({
        id: buildId,
        appId: builtApp.id,
        status: "building",
        reportTokenHash: hash,
        buildRef: buildRefOf(buildId),
        startedAt: new Date(),
        ...overrides
      });

      return { app: builtApp, build, token };
    }

    async function seedFollowingApp(member: Member) {
      const repository = createFakeRepository({ isPrivate: true });
      const installation = await connectFakeInstallation(member);
      const followingApp = await seedOwnApp(member, { repository, githubInstallationId: installation.id });

      return { followingApp, repository };
    }

    async function seedDeployedApp(member: Member) {
      const deployedApp = await seedOwnApp(member, { productionDeploymentRef: faker.string.numeric(7), productionUrl: faker.internet.url() });
      const imageOf = () => `${REGISTRY_HOST}/apps/${deployedApp.id}@sha256:${faker.string.hexadecimal({ length: 64, casing: "lower", prefix: "" })}`;
      const now = Date.now();
      const earlier = await seedAppBuild({ appId: deployedApp.id, status: "ready", image: imageOf(), createdAt: new Date(now - 120_000) });
      const live = await seedAppBuild({ appId: deployedApp.id, status: "ready", image: imageOf(), createdAt: new Date(now - 60_000) });
      const [withProduction] = await db.update(appsTable).set({ productionBuildId: live.id }).where(eq(appsTable.id, deployedApp.id)).returning();

      return { deployedApp: withProduction, earlier, live };
    }

    function servePushedImage(appId: string, buildId: string, { layerBytes = 50 * MB }: { layerBytes?: number } = {}) {
      const [digest, configDigest, layerDigest] = Array.from({ length: 3 }, createDigest);
      const registry = nock(`http://${REGISTRY_HOST}`);
      registry
        .get(`/v2/apps/${appId}/manifests/${buildId}`)
        .reply(
          200,
          { config: { digest: configDigest, size: 1 }, layers: [{ digest: layerDigest, size: 1 }] },
          { "Docker-Content-Digest": digest, "Content-Type": "application/vnd.oci.image.manifest.v1+json" }
        );
      registry.head(`/v2/apps/${appId}/blobs/${configDigest}`).reply(200, undefined, { "Content-Length": String(CONFIG_BYTES) });
      registry.head(`/v2/apps/${appId}/blobs/${layerDigest}`).reply(200, undefined, { "Content-Length": String(layerBytes) });

      return digest;
    }

    async function waitForProduction(appId: string, buildId: string, token: string) {
      await expectJobCompleted(JOB, { data: { buildId, step: "deploy" } });
      await makeJobDue(JOB, { data: { buildId, step: "watch" }, state: "created" });
      await vi.waitFor(async () => expect((await readApp(appId, token)).latestBuild).toMatchObject({ id: buildId, status: "ready" }), {
        timeout: 20_000,
        interval: 250
      });
    }

    async function findApp(id: string) {
      const [row] = await db.select().from(appsTable).where(eq(appsTable.id, id));

      return row;
    }

    async function findAppsOf(organizationId: string) {
      return await db.select().from(appsTable).where(eq(appsTable.organizationId, organizationId));
    }

    async function findBuild(id: string) {
      const [row] = await db.select().from(appBuildsTable).where(eq(appBuildsTable.id, id));

      return row;
    }

    async function findBuildsOf(appId: string) {
      return await db.select().from(appBuildsTable).where(eq(appBuildsTable.appId, appId));
    }

    async function findInstallations(organizationId: string) {
      return await db.select().from(installationsTable).where(eq(installationsTable.organizationId, organizationId));
    }

    const owner = await signUp();

    return {
      owner,
      signUp,
      request,
      reportLogs,
      reportResult,
      connectFakeInstallation,
      seedTeamWithPrivateRepository,
      seedBuildingBuild,
      seedFollowingApp,
      seedDeployedApp,
      servePushedImage,
      waitForProduction,
      findApp,
      findAppsOf,
      findBuild,
      findBuildsOf,
      findInstallations
    };
  }
});
