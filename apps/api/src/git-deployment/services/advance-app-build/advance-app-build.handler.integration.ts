import { faker } from "@faker-js/faker";
import { addMinutes, addSeconds, subMinutes } from "date-fns";
import { eq } from "drizzle-orm";
import createError from "http-errors";
import { container } from "tsyringe";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ApiPgDatabase } from "@src/core";
import { JOB_NAME, POSTGRES_DB, resolveTable } from "@src/core";
import { matchesRegistrySecret } from "@src/git-deployment/lib/registry-secret/registry-secret";
import { hashReportToken } from "@src/git-deployment/lib/report-token/report-token";
import type { AppBuildStatus } from "@src/git-deployment/model-schemas";
import { APP_RUNTIME } from "@src/git-deployment/providers/app-runtime.provider";
import { LEASE_CLOSED_MESSAGE, NOT_READY_MESSAGE, RUNNER_SILENT_MESSAGE, STOPPED_MESSAGE } from "@src/git-deployment/services/app-build/app-build.service";
import { GithubService } from "@src/git-deployment/services/github/github.service";
import { ImageRegistryService } from "@src/git-deployment/services/image-registry/image-registry.service";
import { PruneAppImagesHandler } from "@src/git-deployment/services/prune-app-images/prune-app-images.handler";
import { PruneAppImages, pruneAppImagesKeyFor } from "@src/git-deployment/services/prune-app-images/prune-app-images.job";
import { RegistryTokenService } from "@src/git-deployment/services/registry-token/registry-token.service";
import { AdvanceAppBuildHandler } from "./advance-app-build.handler";
import { AdvanceAppBuild, type AppBuildStep } from "./advance-app-build.job";

import { seedApp, seedAppBuild, seedGithubInstallation, seedRegistryCredential } from "@test/seeders/db/git-deployment.seeder";
import { seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { buildRefOf, FakeAppRuntime } from "@test/services/fake-app-runtime";
import { deleteQueuedJobs, expectJobCompleted, findJobRows, useJobWorkers } from "@test/services/job-queue-harness";

const { REGISTRY_HOST, CALLBACK_BASE_URL } = vi.hoisted(() => {
  const settings = { REGISTRY_HOST: "registry.git-deployments.test", CALLBACK_BASE_URL: "https://console-api.git-deployments.test" };
  process.env.GIT_DEPLOYMENTS_REGISTRY_HOST = settings.REGISTRY_HOST;
  process.env.GIT_DEPLOYMENTS_CALLBACK_BASE_URL = settings.CALLBACK_BASE_URL;
  process.env.GIT_DEPLOYMENTS_BUILD_TIMEOUT_MINUTES = "30";

  return settings;
});

const JOB = AdvanceAppBuild[JOB_NAME];
const INSTALLATION_TOKEN = "ghs_installation_token";

const runtime = new FakeAppRuntime();
container.register(APP_RUNTIME, { useValue: runtime });

const jobWorkers = useJobWorkers(() => [container.resolve(AdvanceAppBuildHandler), container.resolve(PruneAppImagesHandler)]);

describe(AdvanceAppBuildHandler.name, () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await deleteQueuedJobs(JOB);
    await deleteQueuedJobs(PruneAppImages[JOB_NAME]);
  });

  describe("start", () => {
    it("starts a queued build on the runtime with a token only its hash is kept of, run the way a worker runs it", async () => {
      const { app, advance, findBuild } = await setup({ withInstallation: true });
      const build = await seedAppBuild({ appId: app.id, status: "queued" });

      await advance(build.id, "start");

      const run = runtime.runOf(build.id);
      expect(run?.env).toMatchObject({
        CONSOLE_REPOSITORY: app.repository,
        CONSOLE_COMMIT: build.commitSha,
        CONSOLE_GIT_TOKEN: INSTALLATION_TOKEN,
        CONSOLE_IMAGE: `${REGISTRY_HOST}/apps/${app.id}:${build.id}`,
        CONSOLE_REPORT_URL: `${CALLBACK_BASE_URL}/v1/app-builds/${build.id}`
      });
      expect(await findBuild(build.id)).toMatchObject({
        status: "building",
        buildRef: buildRefOf(build.id),
        reportTokenHash: hashReportToken(run?.env.CONSOLE_REPORT_TOKEN ?? ""),
        startedAt: expect.any(Date)
      });
    });

    it("hands a started build a registry credential of its own whose secret only the build row keeps the hash of when Console signs registry tokens", async () => {
      const { app, advance, findBuild } = await setup({ withInstallation: true });
      vi.spyOn(container.resolve(RegistryTokenService), "isConfigured", "get").mockReturnValue(true);
      const build = await seedAppBuild({ appId: app.id, status: "queued" });

      await advance(build.id, "start");

      const { username, password } = registryLoginOf(runtime.runOf(build.id)?.env.CONSOLE_REGISTRY_AUTH);
      const { registrySecretHash } = await findBuild(build.id);
      expect(username).toBe(`build_${build.id}`);
      expect(registrySecretHash).toEqual(expect.stringMatching(/^[0-9a-f]{64}$/));
      expect(matchesRegistrySecret(password, registrySecretHash)).toBe(true);
    });

    it("fails a queued build no registry credential can be issued for, without starting anything", async () => {
      const { app, advance, findBuild } = await setup({ withInstallation: true });
      vi.spyOn(container.resolve(ImageRegistryService), "issueBuildCredentials").mockImplementation(() => {
        throw createError(503, "Git deployments have no image registry in this Console environment");
      });
      const build = await seedAppBuild({ appId: app.id, status: "queued" });

      await advance(build.id, "start");

      expect(runtime.runOf(build.id)).toBeUndefined();
      expect(await findBuild(build.id)).toMatchObject({
        status: "failed",
        error: "The build could not start: Git deployments have no image registry in this Console environment",
        finishedAt: expect.any(Date)
      });
    });

    it("queues the expiry of a started build for when its time limit runs out, and its first progress check", async () => {
      const { app, advance } = await setup({ withInstallation: true });
      const build = await seedAppBuild({ appId: app.id, status: "queued" });

      await advance(build.id, "start");

      const [expiry] = await findJobRows(JOB, { data: { buildId: build.id, step: "expire" }, state: "created" });
      expect(new Date(expiry.start_after).getTime()).toBeGreaterThan(addMinutes(new Date(), 29).getTime());
      expect(await findJobRows(JOB, { data: { buildId: build.id, step: "check" }, state: "created" })).toHaveLength(1);
    });

    it("fails a queued build whose GitHub installation was removed without starting anything", async () => {
      const { app, advance, findBuild } = await setup({ withInstallation: true, installationRemovedAt: new Date() });
      const build = await seedAppBuild({ appId: app.id, status: "queued" });

      await advance(build.id, "start");

      expect(runtime.runOf(build.id)).toBeUndefined();
      expect(await findBuild(build.id)).toMatchObject({
        status: "failed",
        error: "The build could not start: GitHub access to this repository was removed",
        finishedAt: expect.any(Date)
      });
    });
  });

  describe("deploy", () => {
    it("deploys the image the registry answered for, stops the build lease and records the production deployment", async () => {
      const { app, advance, findApp, findBuild } = await setup();
      const build = await seedAppBuild({ appId: app.id, status: "deploying", image: imageOf(app.id), buildRef: buildRefOf(faker.string.uuid()) });

      await advance(build.id, "deploy");

      expect(runtime.releasesOf(app.id)).toEqual([{ image: build.image, credentials: undefined }]);
      expect(runtime.hasStoppedBuild(build.buildRef!)).toBe(true);
      expect(await findApp(app.id)).toMatchObject({ productionDeploymentRef: expect.stringMatching(/^\d+$/), productionBuildId: null });
      expect(await findBuild(build.id)).toMatchObject({ status: "deploying" });
      expect(await findJobRows(JOB, { data: { buildId: build.id, step: "watch" }, state: "created" })).toHaveLength(1);
    });

    it("deploys with a pull credential of the App's own once the registry uses token auth, records it and revokes the ones the App held before", async () => {
      const { app, advance, findApp, findCredentialsOf, useTokenAuth } = await setup();
      useTokenAuth();
      const previous = await seedRegistryCredential({ appId: app.id });
      const build = await seedAppBuild({ appId: app.id, status: "deploying", image: imageOf(app.id) });

      await advance(build.id, "deploy");

      const credentials = await findCredentialsOf(app.id);
      const issued = credentials.find(({ id }) => id !== previous.id);
      const [release] = runtime.releasesOf(app.id);
      expect(release.credentials).toEqual({ host: REGISTRY_HOST, username: `pull_${issued?.id}`, password: expect.any(String) });
      expect(matchesRegistrySecret(release.credentials?.password ?? "", issued?.secretHash ?? null)).toBe(true);
      expect(issued?.revokedAt).toBeNull();
      expect(credentials.find(({ id }) => id === previous.id)?.revokedAt).toEqual(expect.any(Date));
      expect(await findApp(app.id)).toMatchObject({ registryCredentialId: issued?.id });
    });

    it("keeps the credential the App's deployment holds when the runtime refuses the next one", async () => {
      const { app, advance, findCredentialsOf, useTokenAuth } = await setup();
      useTokenAuth();
      const held = await seedRegistryCredential({ appId: app.id });
      const build = await seedAppBuild({ appId: app.id, status: "deploying", image: imageOf(app.id) });
      runtime.makeUnavailable(app.id);

      await advance(build.id, "deploy");

      expect((await findCredentialsOf(app.id)).find(({ id }) => id === held.id)?.revokedAt).toBeNull();
    });

    it("revokes the pull credential it issued for a deployment the runtime refuses, so no provider can pull with it", async () => {
      const { app, advance, findCredentialsOf, useTokenAuth } = await setup();
      useTokenAuth();
      const held = await seedRegistryCredential({ appId: app.id });
      const build = await seedAppBuild({ appId: app.id, status: "deploying", image: imageOf(app.id) });
      runtime.makeUnavailable(app.id);

      await advance(build.id, "deploy");

      const issued = (await findCredentialsOf(app.id)).filter(({ id }) => id !== held.id);
      expect(issued).toEqual([expect.objectContaining({ revokedAt: expect.any(Date) })]);
    });

    it("fails a deployment the runtime refuses", async () => {
      const { app, advance, findApp, findBuild } = await setup();
      const build = await seedAppBuild({ appId: app.id, status: "deploying", image: imageOf(app.id) });
      runtime.makeUnavailable(app.id);

      await advance(build.id, "deploy");

      expect(await findBuild(build.id)).toMatchObject({ status: "failed", error: "The deployment could not be updated: The provider refused the lease" });
      expect(await findApp(app.id)).toMatchObject({ productionDeploymentRef: null });
    });
  });

  describe("watch", () => {
    it("makes a deployment that came up ready the production of its app", async () => {
      const { app, advance, findApp, findBuild } = await setup();
      const build = await seedAppBuild({ appId: app.id, status: "deploying", image: imageOf(app.id) });
      const url = faker.internet.url();
      runtime.serve(app.id, { state: "ready", url });

      await advance(build.id, "watch", addMinutes(new Date(), 5));

      expect(await findBuild(build.id)).toMatchObject({ status: "ready", finishedAt: expect.any(Date) });
      expect(await findApp(app.id)).toMatchObject({ productionBuildId: build.id, productionUrl: url });
      expect(await findJobRows(PruneAppImages[JOB_NAME], { singletonKey: pruneAppImagesKeyFor(app.id), state: "created" })).toHaveLength(1);
    });

    it("fails a deployment whose app stopped before it became ready", async () => {
      const { app, advance, findApp, findBuild } = await setup();
      const build = await seedAppBuild({ appId: app.id, status: "deploying", image: imageOf(app.id) });
      runtime.serve(app.id, { state: "gone" });

      await advance(build.id, "watch", addMinutes(new Date(), 5));

      expect(await findBuild(build.id)).toMatchObject({ status: "failed", error: STOPPED_MESSAGE });
      expect(await findApp(app.id)).toMatchObject({ productionBuildId: null, productionUrl: null });
    });

    it("fails a deployment still pending past its deadline", async () => {
      const { app, advance, findBuild } = await setup();
      const build = await seedAppBuild({ appId: app.id, status: "deploying", image: imageOf(app.id) });

      await advance(build.id, "watch", subMinutes(new Date(), 1));

      expect(await findBuild(build.id)).toMatchObject({ status: "failed", error: NOT_READY_MESSAGE });
    });

    it("watches a pending deployment again before its deadline", async () => {
      const { app, advance, findBuild } = await setup();
      const build = await seedAppBuild({ appId: app.id, status: "deploying", image: imageOf(app.id) });

      await advance(build.id, "watch", addMinutes(new Date(), 5));

      expect(await findBuild(build.id)).toMatchObject({ status: "deploying" });
      expect(await findJobRows(JOB, { data: { buildId: build.id, step: "watch" }, state: "created" })).toHaveLength(1);
    });
  });

  describe("expire", () => {
    it("fails a build that reached its time limit and stops its lease", async () => {
      const { app, advance, findBuild } = await setup();
      const build = await seedAppBuild({ appId: app.id, status: "building", buildRef: buildRefOf(faker.string.uuid()) });

      await advance(build.id, "expire");

      expect(await findBuild(build.id)).toMatchObject({ status: "failed", error: "The build reached its time limit of 30 minutes." });
      expect(runtime.hasStoppedBuild(build.buildRef!)).toBe(true);
      expect(await findJobRows(PruneAppImages[JOB_NAME], { singletonKey: pruneAppImagesKeyFor(app.id), state: "created" })).toHaveLength(1);
    });
  });

  describe("check", () => {
    it("fails a build whose lease ended under it as interrupted and stops what is left of it", async () => {
      const { app, advance, findBuild } = await setup();
      const build = await seedAppBuild({ appId: app.id, status: "building", buildRef: buildRefOf(faker.string.uuid()), logsReceivedBytes: 12 });
      runtime.endBuild(build.buildRef!);

      await advance(build.id, "check");

      expect(await findBuild(build.id)).toMatchObject({ status: "failed", error: LEASE_CLOSED_MESSAGE, finishedAt: expect.any(Date) });
      expect(runtime.hasStoppedBuild(build.buildRef!)).toBe(true);
      expect(await findJobRows(JOB, { data: { buildId: build.id, step: "check" }, state: "created" })).toHaveLength(0);
    });

    it("fails a build whose runner stopped reporting as interrupted and stops its lease", async () => {
      const { app, advance, findBuild } = await setup();
      const build = await seedAppBuild({
        appId: app.id,
        status: "building",
        buildRef: buildRefOf(faker.string.uuid()),
        logsReceivedBytes: 12,
        updatedAt: subMinutes(new Date(), 6)
      });

      await advance(build.id, "check");

      expect(await findBuild(build.id)).toMatchObject({ status: "failed", error: RUNNER_SILENT_MESSAGE });
      expect(runtime.hasStoppedBuild(build.buildRef!)).toBe(true);
    });

    it("checks a build that is still reporting again a minute later", async () => {
      const { app, advance, findBuild } = await setup();
      const build = await seedAppBuild({ appId: app.id, status: "building", buildRef: buildRefOf(faker.string.uuid()), logsReceivedBytes: 12 });

      await advance(build.id, "check");

      expect(await findBuild(build.id)).toEqual(build);
      const [nextCheck] = await findJobRows(JOB, { data: { buildId: build.id, step: "check" }, state: "created" });
      expect(new Date(nextCheck.start_after).getTime()).toBeGreaterThan(addSeconds(new Date(), 50).getTime());
    });
  });

  describe("stop", () => {
    it("stops the build lease the step names", async () => {
      const { app, advance } = await setup();
      const build = await seedAppBuild({ appId: app.id, status: "failed", buildRef: buildRefOf(faker.string.uuid()) });

      await advance(build.id, "stop", undefined, build.buildRef!);

      expect(runtime.hasStoppedBuild(build.buildRef!)).toBe(true);
    });
  });

  it.each<{ step: AppBuildStep; status: AppBuildStatus }>([
    { step: "start", status: "cancelled" },
    { step: "check", status: "deploying" },
    { step: "deploy", status: "failed" },
    { step: "watch", status: "ready" },
    { step: "expire", status: "deploying" }
  ])("leaves a $status build untouched on the $step step", async ({ step, status }) => {
    const { app, advance, findBuild } = await setup();
    const build = await seedAppBuild({ appId: app.id, status, image: imageOf(app.id), buildRef: buildRefOf(faker.string.uuid()) });

    await advance(build.id, step, addMinutes(new Date(), 5));

    expect(await findBuild(build.id)).toEqual(build);
    expect(runtime.runOf(build.id)).toBeUndefined();
    expect(runtime.hasStoppedBuild(build.buildRef!)).toBe(false);
  });

  function registryLoginOf(registryAuth: string | undefined) {
    const [authorization] = Object.values(JSON.parse(registryAuth ?? "{}") as Record<string, string>);
    const [username, password] = Buffer.from(authorization.replace(/^Basic /, ""), "base64")
      .toString()
      .split(":");

    return { username, password };
  }

  function imageOf(appId: string) {
    return `${REGISTRY_HOST}/apps/${appId}@sha256:${faker.string.hexadecimal({ length: 64, casing: "lower", prefix: "" })}`;
  }

  async function setup(input: { withInstallation?: boolean; installationRemovedAt?: Date } = {}) {
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const appsTable = resolveTable("Apps");
    const appBuildsTable = resolveTable("AppBuilds");
    const credentialsTable = resolveTable("RegistryCredentials");
    const { enqueue, startWorkers } = await jobWorkers();
    const { user, organization, project } = await seedOrganizationWithOwner();
    const installation = input.withInstallation
      ? await seedGithubInstallation({ organizationId: organization.id, userId: user.id, removedAt: input.installationRemovedAt ?? null })
      : undefined;
    const app = await seedApp({ organizationId: organization.id, projectId: project.id, userId: user.id, githubInstallationId: installation?.id ?? null });
    vi.spyOn(container.resolve(GithubService), "createInstallationToken").mockResolvedValue(INSTALLATION_TOKEN);

    async function advance(buildId: string, step: AppBuildStep, deadline?: Date, buildRef?: string) {
      const singletonKey = `${buildId}.${step}.enqueued-by-test`;
      await enqueue(new AdvanceAppBuild({ buildId, step, deadline: deadline?.toISOString(), buildRef }), { singletonKey });
      await startWorkers();
      await expectJobCompleted(JOB, { singletonKey });
    }

    async function findBuild(id: string) {
      const [build] = await db.select().from(appBuildsTable).where(eq(appBuildsTable.id, id));

      return build;
    }

    async function findApp(id: string) {
      const [row] = await db.select().from(appsTable).where(eq(appsTable.id, id));

      return row;
    }

    async function findCredentialsOf(appId: string) {
      return await db.select().from(credentialsTable).where(eq(credentialsTable.appId, appId));
    }

    function useTokenAuth() {
      vi.spyOn(container.resolve(RegistryTokenService), "isConfigured", "get").mockReturnValue(true);
    }

    return { app, advance, findApp, findBuild, findCredentialsOf, useTokenAuth };
  }
});
