import { mock, type MockProxy } from "@akashnetwork/dev-config/test/mock";
import { faker } from "@faker-js/faker";
import { describe, expect, it, onTestFinished, vi } from "bun:test";
import createError from "http-errors";

import type { UserWalletOutput, UserWalletRepository } from "@src/billing/repositories/user-wallet/user-wallet.repository";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import type { JobQueueService } from "@src/core/services/job-queue/job-queue.service";
import type { TxService } from "@src/core/services/tx/tx.service";
import { envSchema, type GitDeploymentConfig } from "@src/git-deployment/config/env.config";
import { BUILD_RUNNER_SCRIPT } from "@src/git-deployment/lib/build-runner/build-runner";
import { hashReportToken } from "@src/git-deployment/lib/report-token/report-token";
import type { AppOutput, AppRepository } from "@src/git-deployment/repositories/app/app.repository";
import type { AppBuildOutput, AppBuildRepository } from "@src/git-deployment/repositories/app-build/app-build.repository";
import type { GithubInstallationRepository } from "@src/git-deployment/repositories/github-installation/github-installation.repository";
import { AdvanceAppBuild } from "@src/git-deployment/services/advance-app-build/advance-app-build.job";
import { type AppRuntime, AppRuntimeBusyError } from "@src/git-deployment/services/app-runtime/app-runtime";
import type { GithubService } from "@src/git-deployment/services/github/github.service";
import type { ImageRegistryService } from "@src/git-deployment/services/image-registry/image-registry.service";
import { PruneAppImages } from "@src/git-deployment/services/prune-app-images/prune-app-images.job";
import { AppBuildService, BUILD_FAILED_MESSAGE, IMAGE_SIZE_UNKNOWN_MESSAGE, UNBOUND_IMAGE_MESSAGE } from "./app-build.service";

import { mockConfigService } from "@test/mocks/config-service.mock";
import { createApp, createAppBuild, createGithubCommit, createGithubInstallation } from "@test/seeders/git-deployment.seeder";
import { createUserWallet } from "@test/seeders/user-wallet.seeder";

const NOW = new Date("2026-12-01T10:00:00.000Z");
const REGISTRY_HOST = "registry.example.com";
const BUILDER_IMAGE = "registry.example.com/builder:24";
const CALLBACK_BASE_URL = "https://builds.console-api.example.com";
const SERVER_ORIGIN = "https://console-api.example.com";
const LOG_CUT_NOTICE = "\n[The build log reached its size limit and was cut here]\n";
const MB = 1024 * 1024;
const GB = 1024 * MB;
const PUSHED_DIGEST = `sha256:${"a".repeat(64)}`;

describe(AppBuildService.name, () => {
  describe("queue", () => {
    it("records a queued build of the commit and enqueues its start step in one transaction", async () => {
      const app = createApp();
      const commit = createGithubCommit();
      const created = createAppBuild({ appId: app.id, trigger: "push", branch: "release", commitSha: commit.sha });
      const { service, appBuildRepository, jobQueueService, txService } = setup();
      appBuildRepository.findUnfinishedByAppId.mockResolvedValue([]);
      appBuildRepository.create.mockResolvedValue(created);

      const build = await service.queue(app, { trigger: "push", branch: "release", commit });

      expect(build).toBe(created);
      expect(txService.transaction).toHaveBeenCalledTimes(1);
      expect(appBuildRepository.findUnfinishedByAppId).toHaveBeenCalledWith(app.id);
      expect(appBuildRepository.create).toHaveBeenCalledWith({
        appId: app.id,
        trigger: "push",
        branch: "release",
        commitSha: commit.sha,
        commitMessage: commit.message,
        commitAuthor: commit.author
      });
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new AdvanceAppBuild({ buildId: created.id, step: "start" }));
    });

    it("locks the app before it cancels anything, so builds of one app are queued one at a time", async () => {
      const app = createApp();
      const { service, appBuildRepository, unscopedAppRepository } = setup();
      appBuildRepository.findUnfinishedByAppId.mockResolvedValue([]);
      appBuildRepository.create.mockResolvedValue(createAppBuild({ appId: app.id }));

      await service.queue(app, { trigger: "manual", branch: "main", commit: createGithubCommit() });

      expect(unscopedAppRepository.lockById).toHaveBeenCalledWith(app.id);
      expect(unscopedAppRepository.lockById.mock.invocationCallOrder[0]).toBeLessThan(appBuildRepository.findUnfinishedByAppId.mock.invocationCallOrder[0]);
    });

    it("queues nothing for an app deleted meanwhile", async () => {
      const app = createApp();
      const { service, appBuildRepository, jobQueueService } = setup({ app: undefined });

      await expect(service.queue(app, { trigger: "push", branch: "main", commit: createGithubCommit() })).rejects.toMatchObject({
        status: 404,
        message: "App not found"
      });
      expect(appBuildRepository.findUnfinishedByAppId).not.toHaveBeenCalled();
      expect(appBuildRepository.create).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("cuts a commit author name to the length the build record holds", async () => {
      const app = createApp();
      const { service, appBuildRepository } = setup();
      appBuildRepository.findUnfinishedByAppId.mockResolvedValue([]);
      appBuildRepository.create.mockResolvedValue(createAppBuild({ appId: app.id }));

      await service.queue(app, { trigger: "push", branch: "main", commit: createGithubCommit({ author: "a".repeat(256) }) });

      expect(appBuildRepository.create).toHaveBeenCalledWith(expect.objectContaining({ commitAuthor: "a".repeat(255) }));
    });

    it("records no author for a commit without one", async () => {
      const app = createApp();
      const { service, appBuildRepository } = setup();
      appBuildRepository.findUnfinishedByAppId.mockResolvedValue([]);
      appBuildRepository.create.mockResolvedValue(createAppBuild({ appId: app.id }));

      await service.queue(app, { trigger: "push", branch: "main", commit: createGithubCommit({ author: null }) });

      expect(appBuildRepository.create).toHaveBeenCalledWith(expect.objectContaining({ commitAuthor: null }));
    });

    it("cancels the unfinished builds of the app before recording the new one and stops their leases once committed", async () => {
      freezeTime(NOW);
      const app = createApp();
      const superseded = createAppBuild({ appId: app.id, status: "building", buildRef: "build-lease-1" });
      const created = createAppBuild({ appId: app.id });
      const { service, appBuildRepository, jobQueueService, runtime } = setup();
      appBuildRepository.findUnfinishedByAppId.mockResolvedValue([superseded]);
      appBuildRepository.transition.mockResolvedValue({ ...superseded, status: "cancelled" });
      appBuildRepository.create.mockResolvedValue(created);

      await service.queue(app, { trigger: "manual", branch: "main", commit: createGithubCommit() });

      expect(appBuildRepository.transition).toHaveBeenCalledWith(superseded.id, ["queued", "building", "deploying"], {
        status: "cancelled",
        error: "Replaced by a newer deployment.",
        finishedAt: NOW
      });
      expect(appBuildRepository.transition.mock.invocationCallOrder[0]).toBeLessThan(appBuildRepository.create.mock.invocationCallOrder[0]);
      expect(runtime.stopBuild).toHaveBeenCalledWith(app, "build-lease-1");
      expect(runtime.stopBuild.mock.invocationCallOrder[0]).toBeGreaterThan(jobQueueService.enqueue.mock.invocationCallOrder[0]);
    });
  });

  describe("queuePushed", () => {
    const RECEIVED_AT = "2026-12-01T10:00:00.000Z";

    it("queues a build of the pushed commit and logs it", async () => {
      const app = createApp({ autoDeploy: true, productionBranch: "main" });
      const commit = createGithubCommit();
      const { service, appBuildRepository, unscopedAppRepository, jobQueueService, logger } = setup({ app });
      appBuildRepository.findNewestFirstByAppId.mockResolvedValue([createAppBuild({ appId: app.id, createdAt: new Date("2026-12-01T09:59:59.999Z") })]);
      appBuildRepository.findUnfinishedByAppId.mockResolvedValue([]);
      appBuildRepository.create.mockImplementation(async input => createAppBuild({ ...input, id: "pushed-build" }));

      await service.queuePushed({ appId: app.id, branch: "main", commit, receivedAt: RECEIVED_AT });

      expect(unscopedAppRepository.lockById).toHaveBeenCalledWith(app.id);
      expect(unscopedAppRepository.lockById.mock.invocationCallOrder[0]).toBeLessThan(appBuildRepository.findNewestFirstByAppId.mock.invocationCallOrder[0]);
      expect(appBuildRepository.findNewestFirstByAppId).toHaveBeenCalledWith(app.id, 1);
      expect(appBuildRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ appId: app.id, trigger: "push", branch: "main", commitSha: commit.sha, createdAt: new Date(RECEIVED_AT) })
      );
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new AdvanceAppBuild({ buildId: "pushed-build", step: "start" }));
      expect(logger.info).toHaveBeenCalledWith({ event: "APP_BUILD_QUEUED_FROM_PUSH", appId: app.id, buildId: "pushed-build" });
    });

    it("builds a push that arrived in the same millisecond as another push, whose build it replaces", async () => {
      const app = createApp({ autoDeploy: true, productionBranch: "main" });
      const commit = createGithubCommit();
      const { service, appBuildRepository } = setup({ app });
      appBuildRepository.findNewestFirstByAppId.mockResolvedValue([
        createAppBuild({ appId: app.id, createdAt: new Date(RECEIVED_AT), commitSha: createGithubCommit().sha })
      ]);
      appBuildRepository.findUnfinishedByAppId.mockResolvedValue([]);
      appBuildRepository.create.mockImplementation(async input => createAppBuild(input));

      await service.queuePushed({ appId: app.id, branch: "main", commit, receivedAt: RECEIVED_AT });

      expect(appBuildRepository.create).toHaveBeenCalledWith(expect.objectContaining({ commitSha: commit.sha, createdAt: new Date(RECEIVED_AT) }));
    });

    it("queues the first build of an App that has none yet", async () => {
      const app = createApp({ autoDeploy: true, productionBranch: "main" });
      const { service, appBuildRepository } = setup({ app });
      appBuildRepository.findNewestFirstByAppId.mockResolvedValue([]);
      appBuildRepository.findUnfinishedByAppId.mockResolvedValue([]);
      appBuildRepository.create.mockImplementation(async input => createAppBuild(input));

      await service.queuePushed({ appId: app.id, branch: "main", commit: createGithubCommit(), receivedAt: RECEIVED_AT });

      expect(appBuildRepository.create).toHaveBeenCalledTimes(1);
    });

    it.each([
      { newestBuild: "queued after the push arrived", createdAt: "2026-12-01T10:00:00.001Z", isOfThePushedCommit: false },
      { newestBuild: "of this same push, handled once already", createdAt: RECEIVED_AT, isOfThePushedCommit: true }
    ])("leaves a build $newestBuild in place, which it only sees once it holds the App", async ({ createdAt, isOfThePushedCommit }) => {
      const app = createApp({ autoDeploy: true, productionBranch: "main" });
      const commit = createGithubCommit();
      const { service, appBuildRepository, unscopedAppRepository, logger } = setup({ app });
      appBuildRepository.findNewestFirstByAppId.mockResolvedValue([
        createAppBuild({ appId: app.id, createdAt: new Date(createdAt), commitSha: isOfThePushedCommit ? commit.sha : createGithubCommit().sha })
      ]);

      await service.queuePushed({ appId: app.id, branch: "main", commit, receivedAt: RECEIVED_AT });

      expect(unscopedAppRepository.lockById.mock.invocationCallOrder[0]).toBeLessThan(appBuildRepository.findNewestFirstByAppId.mock.invocationCallOrder[0]);
      expect(appBuildRepository.findUnfinishedByAppId).not.toHaveBeenCalled();
      expect(appBuildRepository.create).not.toHaveBeenCalled();
      expect(logger.info).not.toHaveBeenCalled();
    });

    it.each([
      { reason: "was deleted meanwhile", app: undefined },
      { reason: "no longer deploys on push", app: createApp({ autoDeploy: false, productionBranch: "main" }) },
      { reason: "now deploys another branch", app: createApp({ autoDeploy: true, productionBranch: "release" }) }
    ])("queues nothing for an App that $reason", async ({ app }) => {
      const { service, appBuildRepository } = setup({ app });
      appBuildRepository.findNewestFirstByAppId.mockResolvedValue([]);

      await service.queuePushed({ appId: app?.id ?? faker.string.uuid(), branch: "main", commit: createGithubCommit(), receivedAt: RECEIVED_AT });

      expect(appBuildRepository.findNewestFirstByAppId).not.toHaveBeenCalled();
      expect(appBuildRepository.create).not.toHaveBeenCalled();
    });

    it("fails, so the job is tried again, while another change holds the App for too long", async () => {
      const app = createApp({ autoDeploy: true, productionBranch: "main" });
      const { service, appBuildRepository, unscopedAppRepository } = setup({ app });
      unscopedAppRepository.lockById.mockRejectedValue(appBusy());

      await expect(service.queuePushed({ appId: app.id, branch: "main", commit: createGithubCommit(), receivedAt: RECEIVED_AT })).rejects.toMatchObject({
        status: 409,
        errorCode: "app_busy"
      });

      expect(appBuildRepository.create).not.toHaveBeenCalled();
    });
  });

  describe("queueRollback", () => {
    it("records a build that deploys the image of the target without building and enqueues its deploy step", async () => {
      freezeTime(NOW);
      const app = createApp();
      const target = createAppBuild({
        appId: app.id,
        status: "ready",
        image: `${REGISTRY_HOST}/apps/${app.id}@sha256:${faker.string.hexadecimal({ length: 64 })}`
      });
      const created = createAppBuild({ appId: app.id, trigger: "rollback", status: "deploying" });
      const { service, appBuildRepository, jobQueueService, txService } = setup({ build: target });
      appBuildRepository.findUnfinishedByAppId.mockResolvedValue([]);
      appBuildRepository.create.mockResolvedValue(created);

      const build = await service.queueRollback(app, target);

      expect(build).toBe(created);
      expect(txService.transaction).toHaveBeenCalledTimes(1);
      expect(appBuildRepository.findUnfinishedByAppId).toHaveBeenCalledWith(app.id);
      expect(appBuildRepository.create).toHaveBeenCalledWith({
        appId: app.id,
        trigger: "rollback",
        status: "deploying",
        branch: target.branch,
        commitSha: target.commitSha,
        commitMessage: target.commitMessage,
        commitAuthor: target.commitAuthor,
        image: target.image,
        startedAt: NOW
      });
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new AdvanceAppBuild({ buildId: created.id, step: "deploy" }));
    });

    it("cancels the unfinished builds of the app before recording the rollback", async () => {
      const app = createApp();
      const superseded = createAppBuild({ appId: app.id, status: "queued" });
      const target = createAppBuild({ appId: app.id, status: "ready", image: `${REGISTRY_HOST}/apps/${app.id}@sha256:${"a".repeat(64)}` });
      const { service, appBuildRepository } = setup({ build: target });
      appBuildRepository.findUnfinishedByAppId.mockResolvedValue([superseded]);
      appBuildRepository.transition.mockResolvedValue(undefined);
      appBuildRepository.create.mockResolvedValue(createAppBuild({ appId: app.id }));

      await service.queueRollback(app, target);

      expect(appBuildRepository.transition).toHaveBeenCalledWith(
        superseded.id,
        ["queued", "building", "deploying"],
        expect.objectContaining({ status: "cancelled" })
      );
      expect(appBuildRepository.transition.mock.invocationCallOrder[0]).toBeLessThan(appBuildRepository.create.mock.invocationCallOrder[0]);
    });

    it("refuses with 409 and records nothing when the target's image was pruned since the rollback was asked for", async () => {
      const app = createApp();
      const target = createAppBuild({ appId: app.id, status: "ready", image: `${REGISTRY_HOST}/apps/${app.id}@sha256:${"b".repeat(64)}` });
      const { service, appBuildRepository, unscopedAppRepository } = setup({ build: { ...target, image: null } });
      appBuildRepository.findUnfinishedByAppId.mockResolvedValue([]);

      await expect(service.queueRollback(app, target)).rejects.toMatchObject({
        status: 409,
        message: "Only a deployment that became ready can be rolled back to",
        errorCode: "app_build_not_deployable"
      });
      expect(unscopedAppRepository.lockById.mock.invocationCallOrder[0]).toBeLessThan(appBuildRepository.findById.mock.invocationCallOrder[0]);
      expect(appBuildRepository.findById).toHaveBeenCalledWith(target.id);
      expect(appBuildRepository.create).not.toHaveBeenCalled();
    });
  });

  describe("queueImagePrune", () => {
    it("queues one prune of the App's images a minute from now, keyed by App", async () => {
      freezeTime(NOW);
      const { service, jobQueueService } = setup();

      await service.queueImagePrune("app-7");

      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new PruneAppImages({ appId: "app-7" }), {
        singletonKey: "pruneAppImages.app-7",
        startAfter: new Date(NOW.getTime() + 60_000)
      });
    });
  });

  describe("cancelUnfinished", () => {
    it("queues a prune of the App's images when it cancels a build", async () => {
      const app = createApp();
      const { service, appBuildRepository, jobQueueService } = setup();
      appBuildRepository.findUnfinishedByAppId.mockResolvedValue([createAppBuild({ appId: app.id, status: "queued" })]);
      appBuildRepository.transition.mockResolvedValue(undefined);

      await service.cancelUnfinished(app);

      expectImagePruneQueued(jobQueueService, app.id);
    });

    it("queues nothing when no build is unfinished", async () => {
      const app = createApp();
      const { service, appBuildRepository, jobQueueService } = setup();
      appBuildRepository.findUnfinishedByAppId.mockResolvedValue([]);

      await service.cancelUnfinished(app);

      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("cancels every unfinished build from any unfinished status", async () => {
      freezeTime(NOW);
      const app = createApp();
      const [queued, deploying] = [createAppBuild({ appId: app.id, status: "queued" }), createAppBuild({ appId: app.id, status: "deploying" })];
      const { service, appBuildRepository } = setup();
      appBuildRepository.findUnfinishedByAppId.mockResolvedValue([queued, deploying]);
      appBuildRepository.transition.mockResolvedValue(undefined);

      await service.cancelUnfinished(app);

      const cancellation = { status: "cancelled", error: "Replaced by a newer deployment.", finishedAt: NOW };
      expect(appBuildRepository.findUnfinishedByAppId).toHaveBeenCalledWith(app.id);
      expect(appBuildRepository.transition).toHaveBeenCalledTimes(2);
      expect(appBuildRepository.transition).toHaveBeenNthCalledWith(1, queued.id, ["queued", "building", "deploying"], cancellation);
      expect(appBuildRepository.transition).toHaveBeenNthCalledWith(2, deploying.id, ["queued", "building", "deploying"], cancellation);
    });

    it("stops the lease of a cancelled build only once the cancellation commits", async () => {
      const app = createApp();
      const building = createAppBuild({ appId: app.id, status: "building", buildRef: "build-lease-2" });
      const { service, appBuildRepository, txService, runtime } = setup();
      appBuildRepository.findUnfinishedByAppId.mockResolvedValue([building]);
      appBuildRepository.transition.mockResolvedValue({ ...building, status: "cancelled" });

      await service.cancelUnfinished(app);

      expect(runtime.stopBuild).not.toHaveBeenCalled();
      expect(txService.afterCommit).toHaveBeenCalledTimes(1);

      const [stopOnCommit] = txService.afterCommit.mock.calls[0];
      stopOnCommit();

      expect(runtime.stopBuild).toHaveBeenCalledWith(app, "build-lease-2");
    });

    it("stops nothing for a cancelled build that never got a lease", async () => {
      const app = createApp();
      const queued = createAppBuild({ appId: app.id, status: "queued", buildRef: null });
      const { service, appBuildRepository, txService } = setup();
      appBuildRepository.findUnfinishedByAppId.mockResolvedValue([queued]);
      appBuildRepository.transition.mockResolvedValue({ ...queued, status: "cancelled" });

      await service.cancelUnfinished(app);

      expect(txService.afterCommit).not.toHaveBeenCalled();
    });

    it("leaves a build alone when it finished before the cancellation reached it", async () => {
      const app = createApp();
      const { service, appBuildRepository, txService } = setup();
      appBuildRepository.findUnfinishedByAppId.mockResolvedValue([createAppBuild({ appId: app.id, status: "building", buildRef: "build-lease-3" })]);
      appBuildRepository.transition.mockResolvedValue(undefined);

      await service.cancelUnfinished(app);

      expect(txService.afterCommit).not.toHaveBeenCalled();
    });

    it("logs a lease that cannot be stopped and queues another try instead of failing", async () => {
      const app = createApp();
      const building = createAppBuild({ appId: app.id, status: "building", buildRef: "build-lease-4" });
      const error = new Error("provider unreachable");
      const { service, appBuildRepository, txService, runtime, jobQueueService, logger, createLogger } = setup();
      appBuildRepository.findUnfinishedByAppId.mockResolvedValue([building]);
      appBuildRepository.transition.mockResolvedValue({ ...building, status: "cancelled" });
      runtime.stopBuild.mockRejectedValue(error);

      await service.cancelUnfinished(app);
      txService.afterCommit.mock.calls[0][0]();

      expect(createLogger).toHaveBeenCalledWith({ context: "AppBuildService" });
      await vi.waitFor(() =>
        expect(jobQueueService.enqueue).toHaveBeenCalledWith(new AdvanceAppBuild({ buildId: building.id, step: "stop", buildRef: "build-lease-4" }), {
          startAfter: expect.any(Date)
        })
      );
      expect(logger.error).toHaveBeenCalledWith({ event: "APP_BUILD_STOP_FAILED", appId: app.id, buildRef: "build-lease-4", error });
    });

    it("logs a stop whose retry cannot be queued either instead of failing", async () => {
      const app = createApp();
      const building = createAppBuild({ appId: app.id, status: "building", buildRef: "build-lease-24" });
      const error = new Error("database unreachable");
      const { service, appBuildRepository, txService, runtime, jobQueueService, logger } = setup();
      appBuildRepository.findUnfinishedByAppId.mockResolvedValue([building]);
      appBuildRepository.transition.mockResolvedValue({ ...building, status: "cancelled" });
      runtime.stopBuild.mockRejectedValue(new Error("provider unreachable"));
      jobQueueService.enqueue.mockResolvedValueOnce(null).mockRejectedValue(error);

      await service.cancelUnfinished(app);
      txService.afterCommit.mock.calls[0][0]();

      await vi.waitFor(() =>
        expect(logger.error).toHaveBeenCalledWith({ event: "APP_BUILD_STOP_RETRY_NOT_QUEUED", buildId: building.id, buildRef: "build-lease-24", error })
      );
    });
  });

  describe("start", () => {
    it("moves a queued build to building, schedules its expiry and first progress check and starts the runner with everything it reports back with", async () => {
      freezeTime(NOW);
      const installation = createGithubInstallation();
      const app = createApp({ repository: "acme/web-shop", githubInstallationId: installation.id, env: { NEXT_PUBLIC_API_URL: "https://api.example.com" } });
      const build = createAppBuild({ appId: app.id, status: "queued" });
      const { service, appBuildRepository, jobQueueService, runtime, githubService, unscopedGithubInstallationRepository, txService, registryCredentials } =
        setup({ build, app, config: { GIT_DEPLOYMENTS_BUILD_TIMEOUT_MINUTES: 30, GIT_DEPLOYMENTS_MAX_SOURCE_KB: 2048 } });
      unscopedGithubInstallationRepository.findById.mockResolvedValue(installation);
      githubService.createInstallationToken.mockResolvedValue("ghs_installation_token");
      runtime.startBuild.mockResolvedValue("build-lease-5");

      await service.start(build.id);

      const reportToken = runtime.startBuild.mock.calls[0][1].env.CONSOLE_REPORT_TOKEN;
      expect(txService.transaction).toHaveBeenCalledTimes(1);
      expect(appBuildRepository.transition).toHaveBeenCalledTimes(2);
      expect(appBuildRepository.transition).toHaveBeenNthCalledWith(1, build.id, ["queued"], {
        status: "building",
        reportTokenHash: hashReportToken(reportToken),
        registrySecretHash: null,
        startedAt: NOW
      });
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new AdvanceAppBuild({ buildId: build.id, step: "expire" }), {
        startAfter: new Date("2026-12-01T10:30:00.000Z")
      });
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new AdvanceAppBuild({ buildId: build.id, step: "check" }), {
        startAfter: new Date("2026-12-01T10:01:00.000Z")
      });
      expect(unscopedGithubInstallationRepository.findById).toHaveBeenCalledWith(installation.id);
      expect(githubService.createInstallationToken).toHaveBeenCalledWith(installation.installationId, { owner: "acme", name: "web-shop" });
      expect(runtime.startBuild).toHaveBeenCalledWith(app, {
        buildId: build.id,
        builderImage: BUILDER_IMAGE,
        script: BUILD_RUNNER_SCRIPT,
        env: {
          CONSOLE_REPOSITORY: "acme/web-shop",
          CONSOLE_CLONE_URL: "https://github.com/acme/web-shop.git",
          CONSOLE_GIT_TOKEN: "ghs_installation_token",
          CONSOLE_COMMIT: build.commitSha,
          CONSOLE_APP_DIR: "",
          CONSOLE_IMAGE: `${REGISTRY_HOST}/apps/${app.id}:${build.id}`,
          CONSOLE_REGISTRY_AUTH: JSON.stringify({
            [REGISTRY_HOST]: `Basic ${Buffer.from(`${registryCredentials.username}:${registryCredentials.password}`).toString("base64")}`
          }),
          CONSOLE_CREATOR_FLAGS: "",
          CONSOLE_REPORT_URL: `${CALLBACK_BASE_URL}/v1/app-builds/${build.id}`,
          CONSOLE_REPORT_TOKEN: expect.stringMatching(/^[\w-]{43}$/),
          CONSOLE_BUILD_TIMEOUT_SECONDS: "1800",
          CONSOLE_MAX_SOURCE_KB: "2048",
          CONSOLE_KEEP_ALIVE: "true",
          CONSOLE_APP_ENV: "NEXT_PUBLIC_API_URL:aHR0cHM6Ly9hcGkuZXhhbXBsZS5jb20="
        }
      });
      expect(appBuildRepository.transition).toHaveBeenNthCalledWith(2, build.id, ["building"], { buildRef: "build-lease-5" });
      expect(runtime.stopBuild).not.toHaveBeenCalled();
    });

    it("records the hash of a credential of the build's own and hands the build that credential", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "queued" });
      const { service, appBuildRepository, runtime, imageRegistryService } = setup({ build, app });
      const buildCredentials = { host: REGISTRY_HOST, username: `build_${build.id}`, password: faker.string.alphanumeric(43) };
      const secretHash = faker.string.hexadecimal({ length: 64, casing: "lower", prefix: "" });
      imageRegistryService.issueBuildCredentials.mockReturnValue({ credentials: buildCredentials, secretHash });

      await service.start(build.id);

      expect(imageRegistryService.issueBuildCredentials).toHaveBeenCalledWith(build.id);
      expect(appBuildRepository.transition).toHaveBeenNthCalledWith(1, build.id, ["queued"], expect.objectContaining({ registrySecretHash: secretHash }));
      expect(runtime.startBuild.mock.calls[0][1].env.CONSOLE_REGISTRY_AUTH).toBe(
        JSON.stringify({ [REGISTRY_HOST]: `Basic ${Buffer.from(`build_${build.id}:${buildCredentials.password}`).toString("base64")}` })
      );
    });

    it("builds the root directory of an App in a monorepo", async () => {
      const app = createApp({ githubInstallationId: null, rootDirectory: "apps/web" });
      const build = createAppBuild({ appId: app.id, status: "queued" });
      const { service, runtime } = setup({ build, app });
      runtime.startBuild.mockResolvedValue("build-lease-6");

      await service.start(build.id);

      expect(runtime.startBuild).toHaveBeenCalledWith(app, expect.objectContaining({ env: expect.objectContaining({ CONSOLE_APP_DIR: "apps/web" }) }));
    });

    it("builds a public repository without a token, through an insecure registry, on a runtime whose builds exit", async () => {
      const app = createApp({ repository: "acme/public-site", githubInstallationId: null });
      const build = createAppBuild({ appId: app.id, status: "queued" });
      const { service, runtime, githubInstallationRepository } = setup({ build, app, keepsFinishedBuildsAlive: false, insecureRegistryHost: REGISTRY_HOST });
      runtime.startBuild.mockResolvedValue("console-build-1");

      await service.start(build.id);

      expect(githubInstallationRepository.unscoped).not.toHaveBeenCalled();
      expect(runtime.startBuild).toHaveBeenCalledWith(app, {
        buildId: build.id,
        builderImage: BUILDER_IMAGE,
        script: BUILD_RUNNER_SCRIPT,
        env: expect.objectContaining({ CONSOLE_GIT_TOKEN: "", CONSOLE_CREATOR_FLAGS: `-insecure-registry=${REGISTRY_HOST}`, CONSOLE_KEEP_ALIVE: "false" })
      });
    });

    it("builds on the registry copy of the run image when one is configured", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "queued" });
      const { service, runtime } = setup({ build, app, config: { GIT_DEPLOYMENTS_RUN_IMAGE: `${REGISTRY_HOST}/base/heroku-24:24` } });

      await service.start(build.id);

      expect(runtime.startBuild).toHaveBeenCalledWith(
        app,
        expect.objectContaining({ env: expect.objectContaining({ CONSOLE_CREATOR_FLAGS: `-run-image=${REGISTRY_HOST}/base/heroku-24:24` }) })
      );
    });

    it("schedules the expiry after the configured build time limit", async () => {
      freezeTime(NOW);
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "queued" });
      const { service, jobQueueService, runtime } = setup({ build, app, config: { GIT_DEPLOYMENTS_BUILD_TIMEOUT_MINUTES: 7 } });

      await service.start(build.id);

      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new AdvanceAppBuild({ buildId: build.id, step: "expire" }), {
        startAfter: new Date("2026-12-01T10:07:00.000Z")
      });
      expect(runtime.startBuild).toHaveBeenCalledWith(app, expect.objectContaining({ env: expect.objectContaining({ CONSOLE_BUILD_TIMEOUT_SECONDS: "420" }) }));
    });

    it("does nothing for a build that no longer exists", async () => {
      const { service, appBuildRepository, unscopedAppRepository } = setup({ build: undefined, app: createApp() });

      await service.start(faker.string.uuid());

      expect(unscopedAppRepository.findById).not.toHaveBeenCalled();
      expect(appBuildRepository.transition).not.toHaveBeenCalled();
    });

    it("does nothing for a build that is no longer queued", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "building" });
      const { service, appBuildRepository, unscopedAppRepository, runtime } = setup({ build, app });

      await service.start(build.id);

      expect(unscopedAppRepository.findById).not.toHaveBeenCalled();
      expect(appBuildRepository.transition).not.toHaveBeenCalled();
      expect(runtime.startBuild).not.toHaveBeenCalled();
    });

    it("does nothing for a build whose app was deleted", async () => {
      const build = createAppBuild({ status: "queued" });
      const { service, appBuildRepository, unscopedAppRepository, runtime } = setup({ build, app: undefined });

      await service.start(build.id);

      expect(unscopedAppRepository.findById).toHaveBeenCalledWith(build.appId);
      expect(appBuildRepository.transition).not.toHaveBeenCalled();
      expect(runtime.startBuild).not.toHaveBeenCalled();
    });

    it("starts nothing when another worker already moved the build on", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "queued" });
      const { service, appBuildRepository, jobQueueService, runtime } = setup({ build, app });
      appBuildRepository.transition.mockResolvedValue(undefined);

      await service.start(build.id);

      expect(appBuildRepository.transition).toHaveBeenCalledTimes(1);
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(runtime.startBuild).not.toHaveBeenCalled();
    });

    it("stops the lease it just started when the build was cancelled meanwhile", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "queued" });
      const { service, appBuildRepository, runtime } = setup({ build, app });
      appBuildRepository.transition.mockResolvedValueOnce({ ...build, status: "building" }).mockResolvedValueOnce(undefined);
      runtime.startBuild.mockResolvedValue("build-lease-6");

      await service.start(build.id);

      expect(runtime.stopBuild).toHaveBeenCalledWith(app, "build-lease-6");
    });

    it("queues another try at stopping the lease it just started when the build was cancelled meanwhile and the stop failed", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "queued" });
      const { service, appBuildRepository, runtime, jobQueueService } = setup({ build, app });
      appBuildRepository.transition.mockResolvedValueOnce({ ...build, status: "building" }).mockResolvedValueOnce(undefined);
      runtime.startBuild.mockResolvedValue("build-lease-25");
      runtime.stopBuild.mockRejectedValue(new Error("provider unreachable"));

      await service.start(build.id);

      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new AdvanceAppBuild({ buildId: build.id, step: "stop", buildRef: "build-lease-25" }), {
        startAfter: expect.any(Date)
      });
    });

    it("fails the build with the reason the runtime gave when the runner cannot start", async () => {
      freezeTime(NOW);
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "queued" });
      const { service, appBuildRepository, runtime } = setup({ build, app });
      runtime.startBuild.mockRejectedValue(new Error("insufficient balance"));

      await service.start(build.id);

      expect(appBuildRepository.transition).toHaveBeenLastCalledWith(build.id, ["building"], {
        status: "failed",
        error: "The build could not start: insufficient balance",
        finishedAt: NOW
      });
    });

    it("fails the queued build without moving it to building or starting a runner when no registry credential can be issued", async () => {
      freezeTime(NOW);
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "queued" });
      const { service, appBuildRepository, imageRegistryService, jobQueueService, runtime } = setup({ build, app });
      imageRegistryService.issueBuildCredentials.mockImplementation(() => {
        throw createError(503, "Git deployments have no image registry in this Console environment");
      });

      await service.start(build.id);

      expect(appBuildRepository.transition).toHaveBeenCalledTimes(1);
      expect(appBuildRepository.transition).toHaveBeenCalledWith(build.id, ["queued"], {
        status: "failed",
        error: "The build could not start: Git deployments have no image registry in this Console environment",
        finishedAt: NOW
      });
      expect(advanceStepsQueuedBy(jobQueueService)).toEqual([]);
      expectImagePruneQueued(jobQueueService, app.id);
      expect(runtime.startBuild).not.toHaveBeenCalled();
    });

    it("fails the build with whatever the runtime threw when it is not an error", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "queued" });
      const { service, appBuildRepository, runtime } = setup({ build, app });
      runtime.startBuild.mockRejectedValue("docker daemon unreachable");

      await service.start(build.id);

      expect(appBuildRepository.transition).toHaveBeenLastCalledWith(
        build.id,
        ["building"],
        expect.objectContaining({ status: "failed", error: "The build could not start: docker daemon unreachable" })
      );
    });

    it("fails the build without starting a runner when the repository name of the app cannot be read", async () => {
      const app = createApp({ repository: "not a repository" });
      const build = createAppBuild({ appId: app.id, status: "queued" });
      const { service, appBuildRepository, runtime } = setup({ build, app });

      await service.start(build.id);

      expect(runtime.startBuild).not.toHaveBeenCalled();
      expect(appBuildRepository.transition).toHaveBeenLastCalledWith(
        build.id,
        ["building"],
        expect.objectContaining({ status: "failed", error: "The build could not start: The repository name of this App cannot be read" })
      );
    });

    it("has the build report to the public origin of the API when no other address is set for it", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "queued" });
      const { service, runtime } = setup({ build, app, config: { GIT_DEPLOYMENTS_CALLBACK_BASE_URL: undefined } });
      runtime.startBuild.mockResolvedValue("build-lease-6");

      await service.start(build.id);

      expect(runtime.startBuild).toHaveBeenCalledWith(
        app,
        expect.objectContaining({ env: expect.objectContaining({ CONSOLE_REPORT_URL: `${SERVER_ORIGIN}/v1/app-builds/${build.id}` }) })
      );
    });

    it("fails the build when the GitHub installation of the app no longer exists", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "queued" });
      const { service, appBuildRepository, runtime, unscopedGithubInstallationRepository } = setup({ build, app });
      unscopedGithubInstallationRepository.findById.mockResolvedValue(undefined);

      await service.start(build.id);

      expect(runtime.startBuild).not.toHaveBeenCalled();
      expect(appBuildRepository.transition).toHaveBeenLastCalledWith(
        build.id,
        ["building"],
        expect.objectContaining({ status: "failed", error: "The build could not start: GitHub access to this repository was removed" })
      );
    });

    it("fails the build when GitHub reported the installation of the app removed", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "queued" });
      const { service, appBuildRepository, runtime, unscopedGithubInstallationRepository, githubService } = setup({ build, app });
      unscopedGithubInstallationRepository.findById.mockResolvedValue(createGithubInstallation({ id: app.githubInstallationId!, removedAt: NOW }));

      await service.start(build.id);

      expect(githubService.createInstallationToken).not.toHaveBeenCalled();
      expect(runtime.startBuild).not.toHaveBeenCalled();
      expect(appBuildRepository.transition).toHaveBeenLastCalledWith(
        build.id,
        ["building"],
        expect.objectContaining({ status: "failed", error: "The build could not start: GitHub access to this repository was removed" })
      );
    });
  });

  describe("appendLogs", () => {
    it("rejects a report for a build that does not exist", async () => {
      const { service, appBuildRepository } = setup({ build: undefined });

      await expect(service.appendLogs(faker.string.uuid(), "token", 0, Buffer.from("log"))).rejects.toMatchObject({
        status: 401,
        message: "Unknown build or token"
      });
      expect(appBuildRepository.appendLogs).not.toHaveBeenCalled();
    });

    it("rejects a report carrying another token than the build's", async () => {
      const { build } = reportingBuild({ status: "building" });
      const { service, appBuildRepository } = setup({ build });

      await expect(service.appendLogs(build.id, "forged-token", 0, Buffer.from("log"))).rejects.toMatchObject({
        status: 401,
        message: "Unknown build or token"
      });
      expect(appBuildRepository.appendLogs).not.toHaveBeenCalled();
    });

    it("rejects a report for a build that was never given a token", async () => {
      const build = createAppBuild({ status: "building", reportTokenHash: null });
      const { service } = setup({ build });

      await expect(service.appendLogs(build.id, "any-token", 0, Buffer.from("log"))).rejects.toMatchObject({ status: 401 });
    });

    it("appends a chunk that starts where the stored log ends", async () => {
      const { build, token } = reportingBuild({ status: "building", logsReceivedBytes: 10 });
      const { service, appBuildRepository } = setup({ build });

      await service.appendLogs(build.id, token, 10, Buffer.from("abc"));

      expect(appBuildRepository.appendLogs).toHaveBeenCalledWith(build.id, { receivedBytes: 10, chunkBytes: 3, text: "abc" });
    });

    it("asks for the chunk again when another chunk was stored at the same time", async () => {
      const { build, token } = reportingBuild({ status: "building", logsReceivedBytes: 0 });
      const { service, appBuildRepository } = setup({ build });
      appBuildRepository.appendLogs.mockResolvedValue(false);

      await expect(service.appendLogs(build.id, token, 0, Buffer.from("abc"))).rejects.toMatchObject({
        status: 409,
        message: "Another part of the build log was stored at the same time. Send this part again."
      });
    });

    it("rejects a chunk that starts past the end of the stored log", async () => {
      const { build, token } = reportingBuild({ status: "building", logsReceivedBytes: 10 });
      const { service, appBuildRepository } = setup({ build });

      await expect(service.appendLogs(build.id, token, 11, Buffer.from("abc"))).rejects.toMatchObject({
        status: 409,
        message: "The build log is missing the part before this chunk"
      });
      expect(appBuildRepository.appendLogs).not.toHaveBeenCalled();
    });

    it("appends only the part of a chunk that is not stored yet", async () => {
      const { build, token } = reportingBuild({ status: "building", logsReceivedBytes: 10 });
      const { service, appBuildRepository } = setup({ build });

      await service.appendLogs(build.id, token, 6, Buffer.from("abcdefgh"));

      expect(appBuildRepository.appendLogs).toHaveBeenCalledWith(build.id, { receivedBytes: 10, chunkBytes: 4, text: "efgh" });
    });

    it("stores nothing of a chunk that is already stored in full but counts it as the build still working", async () => {
      const { build, token } = reportingBuild({ status: "building", logsReceivedBytes: 10 });
      const { service, appBuildRepository } = setup({ build });

      await service.appendLogs(build.id, token, 6, Buffer.from("abcd"));

      expect(appBuildRepository.appendLogs).not.toHaveBeenCalled();
      expect(appBuildRepository.touch).toHaveBeenCalledWith(build.id);
    });

    it("counts an empty chunk at the end of the stored log as the build still working", async () => {
      const { build, token } = reportingBuild({ status: "building", logsReceivedBytes: 10 });
      const { service, appBuildRepository } = setup({ build });

      await service.appendLogs(build.id, token, 10, Buffer.alloc(0));

      expect(appBuildRepository.appendLogs).not.toHaveBeenCalled();
      expect(appBuildRepository.touch).toHaveBeenCalledWith(build.id);
    });

    it("counts nothing from a chunk with new text but the text it stores", async () => {
      const { build, token } = reportingBuild({ status: "building", logsReceivedBytes: 10 });
      const { service, appBuildRepository } = setup({ build });

      await service.appendLogs(build.id, token, 10, Buffer.from("a"));

      expect(appBuildRepository.touch).not.toHaveBeenCalled();
    });

    it("ignores logs of a build that is no longer building", async () => {
      const { build, token } = reportingBuild({ status: "deploying", logsReceivedBytes: 0 });
      const { service, appBuildRepository } = setup({ build });

      await service.appendLogs(build.id, token, 0, Buffer.from("late line"));

      expect(appBuildRepository.appendLogs).not.toHaveBeenCalled();
      expect(appBuildRepository.touch).not.toHaveBeenCalled();
    });

    it("ignores an empty chunk of a build that is no longer building", async () => {
      const { build, token } = reportingBuild({ status: "failed", logsReceivedBytes: 4 });
      const { service, appBuildRepository } = setup({ build });

      await service.appendLogs(build.id, token, 4, Buffer.alloc(0));

      expect(appBuildRepository.touch).not.toHaveBeenCalled();
    });

    it("strips terminal control sequences and NUL characters from the stored text", async () => {
      const escape = String.fromCharCode(27);
      const chunk = Buffer.from(`${escape}[1;32mBuilding${escape}[0m done${escape}[?25l${String.fromCharCode(0)}\n`);
      const { build, token } = reportingBuild({ status: "building", logsReceivedBytes: 0 });
      const { service, appBuildRepository } = setup({ build });

      await service.appendLogs(build.id, token, 0, chunk);

      expect(appBuildRepository.appendLogs).toHaveBeenCalledWith(build.id, { receivedBytes: 0, chunkBytes: chunk.length, text: "Building done\n" });
    });

    it("keeps what fits under the log size limit and says where the log was cut", async () => {
      const { build, token } = reportingBuild({ status: "building", logsReceivedBytes: 15 });
      const { service, appBuildRepository } = setup({ build, config: { GIT_DEPLOYMENTS_MAX_BUILD_LOG_BYTES: 20 } });

      await service.appendLogs(build.id, token, 15, Buffer.from("0123456789"));

      expect(appBuildRepository.appendLogs).toHaveBeenCalledWith(build.id, { receivedBytes: 15, chunkBytes: 10, text: `01234${LOG_CUT_NOTICE}` });
    });

    it("says where the log was cut when a chunk fills the log size limit exactly", async () => {
      const { build, token } = reportingBuild({ status: "building", logsReceivedBytes: 15 });
      const { service, appBuildRepository } = setup({ build, config: { GIT_DEPLOYMENTS_MAX_BUILD_LOG_BYTES: 20 } });

      await service.appendLogs(build.id, token, 15, Buffer.from("01234"));

      expect(appBuildRepository.appendLogs).toHaveBeenCalledWith(build.id, { receivedBytes: 15, chunkBytes: 5, text: `01234${LOG_CUT_NOTICE}` });
    });

    it("stores a chunk that stays under the log size limit as it is", async () => {
      const { build, token } = reportingBuild({ status: "building", logsReceivedBytes: 15 });
      const { service, appBuildRepository } = setup({ build, config: { GIT_DEPLOYMENTS_MAX_BUILD_LOG_BYTES: 20 } });

      await service.appendLogs(build.id, token, 15, Buffer.from("0123"));

      expect(appBuildRepository.appendLogs).toHaveBeenCalledWith(build.id, { receivedBytes: 15, chunkBytes: 4, text: "0123" });
    });

    it("counts but no longer stores what the build sends once the log is full", async () => {
      const { build, token } = reportingBuild({ status: "building", logsReceivedBytes: 20 });
      const { service, appBuildRepository } = setup({ build, config: { GIT_DEPLOYMENTS_MAX_BUILD_LOG_BYTES: 20 } });

      await service.appendLogs(build.id, token, 20, Buffer.from("more"));

      expect(appBuildRepository.appendLogs).toHaveBeenCalledWith(build.id, { receivedBytes: 20, chunkBytes: 4, text: "" });
    });
  });

  describe("reportResult", () => {
    it("rejects a result reported with another token than the build's", async () => {
      const { build } = reportingBuild({ status: "building" });
      const { service, appBuildRepository } = setup({ build });

      await expect(service.reportResult(build.id, "forged-token", { status: "succeeded", digest: PUSHED_DIGEST })).rejects.toMatchObject({
        status: 401,
        message: "Unknown build or token"
      });
      expect(appBuildRepository.transition).not.toHaveBeenCalled();
    });

    it("rejects a result for a build that does not exist", async () => {
      const { service } = setup({ build: undefined });

      await expect(service.reportResult(faker.string.uuid(), "token", { status: "succeeded", digest: PUSHED_DIGEST })).rejects.toMatchObject({
        status: 401,
        message: "Unknown build or token"
      });
    });

    it("moves a succeeded build to deploying with the image digest the registry answers for and enqueues its deploy step", async () => {
      const { build, token } = reportingBuild({ status: "building" });
      const image = `${REGISTRY_HOST}/apps/${build.appId}@sha256:${faker.string.hexadecimal({ length: 64 })}`;
      const { service, appBuildRepository, imageRegistryService, jobQueueService, txService } = setup({ build });
      imageRegistryService.findPushedImage.mockResolvedValue({ reference: image, digest: PUSHED_DIGEST, bytes: 300 * MB });

      await service.reportResult(build.id, token, { status: "succeeded", digest: PUSHED_DIGEST });

      expect(imageRegistryService.findPushedImage).toHaveBeenCalledWith({ appId: build.appId, buildId: build.id });
      expect(txService.transaction).toHaveBeenCalledTimes(1);
      expect(appBuildRepository.transition).toHaveBeenCalledWith(build.id, ["building"], { status: "deploying", image });
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new AdvanceAppBuild({ buildId: build.id, step: "deploy" }));
    });

    it("enqueues no deploy step when the build was cancelled meanwhile", async () => {
      const { build, token } = reportingBuild({ status: "building" });
      const { service, appBuildRepository, imageRegistryService, jobQueueService } = setup({ build });
      imageRegistryService.findPushedImage.mockResolvedValue({
        reference: `${REGISTRY_HOST}/apps/${build.appId}@sha256:abc`,
        digest: PUSHED_DIGEST,
        bytes: MB
      });
      appBuildRepository.transition.mockResolvedValue(undefined);

      await service.reportResult(build.id, token, { status: "succeeded", digest: PUSHED_DIGEST });

      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("fails a succeeded build whose tag resolves to another digest than the one it pushed, without deploying it, and stops its lease", async () => {
      freezeTime(NOW);
      const app = createApp();
      const { build, token } = reportingBuild({ appId: app.id, status: "building", buildRef: "build-lease-40" });
      const overwrittenDigest = `sha256:${"b".repeat(64)}`;
      const { service, appBuildRepository, imageRegistryService, jobQueueService, runtime, logger } = setup({ build, app });
      imageRegistryService.findPushedImage.mockResolvedValue({
        reference: `${REGISTRY_HOST}/apps/${app.id}@${overwrittenDigest}`,
        digest: overwrittenDigest,
        bytes: MB
      });

      await service.reportResult(build.id, token, { status: "succeeded", digest: PUSHED_DIGEST });

      expect(appBuildRepository.transition).toHaveBeenCalledTimes(1);
      expect(appBuildRepository.transition).toHaveBeenCalledWith(build.id, ["building"], {
        status: "failed",
        error: UNBOUND_IMAGE_MESSAGE,
        finishedAt: NOW
      });
      expect(runtime.stopBuild).toHaveBeenCalledWith(app, "build-lease-40");
      expect(advanceStepsQueuedBy(jobQueueService)).toEqual([]);
      expectImagePruneQueued(jobQueueService, app.id);
      expect(logger.warn).toHaveBeenCalledWith({
        event: "APP_BUILD_IMAGE_NOT_BOUND_TO_BUILD",
        appId: app.id,
        buildId: build.id,
        reportedDigest: PUSHED_DIGEST,
        taggedDigest: overwrittenDigest
      });
    });

    it("fails a succeeded build that reports no digest without asking the registry, and stops its lease", async () => {
      freezeTime(NOW);
      const app = createApp();
      const { build, token } = reportingBuild({ appId: app.id, status: "building", buildRef: "build-lease-41" });
      const { service, appBuildRepository, imageRegistryService, jobQueueService, runtime, logger } = setup({ build, app });

      await service.reportResult(build.id, token, { status: "succeeded" });

      expect(imageRegistryService.findPushedImage).not.toHaveBeenCalled();
      expect(appBuildRepository.transition).toHaveBeenCalledTimes(1);
      expect(appBuildRepository.transition).toHaveBeenCalledWith(build.id, ["building"], {
        status: "failed",
        error: UNBOUND_IMAGE_MESSAGE,
        finishedAt: NOW
      });
      expect(runtime.stopBuild).toHaveBeenCalledWith(app, "build-lease-41");
      expect(advanceStepsQueuedBy(jobQueueService)).toEqual([]);
      expectImagePruneQueued(jobQueueService, app.id);
      expect(logger.warn).toHaveBeenCalledWith({
        event: "APP_BUILD_IMAGE_NOT_BOUND_TO_BUILD",
        appId: app.id,
        buildId: build.id,
        reportedDigest: undefined,
        taggedDigest: undefined
      });
    });

    it("logs nothing about the image of a build that had already been moved on when its digest did not match", async () => {
      const { build, token } = reportingBuild({ status: "building" });
      const { service, appBuildRepository, logger } = setup({ build });
      appBuildRepository.transition.mockResolvedValue(undefined);

      await service.reportResult(build.id, token, { status: "succeeded" });

      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("fails a failed build with the build's own message, whatever digest it reports", async () => {
      const { build, token } = reportingBuild({ status: "building" });
      const { service, appBuildRepository, imageRegistryService, logger } = setup({ build });

      await service.reportResult(build.id, token, { status: "failed", digest: PUSHED_DIGEST });

      expect(imageRegistryService.findPushedImage).not.toHaveBeenCalled();
      expect(appBuildRepository.transition).toHaveBeenCalledWith(
        build.id,
        ["building"],
        expect.objectContaining({ status: "failed", error: BUILD_FAILED_MESSAGE })
      );
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("fails a succeeded build whose image the registry does not have and stops its lease", async () => {
      freezeTime(NOW);
      const app = createApp();
      const { build, token } = reportingBuild({ appId: app.id, status: "building", buildRef: "build-lease-7" });
      const { service, appBuildRepository, imageRegistryService, jobQueueService, runtime } = setup({ build, app });
      imageRegistryService.findPushedImage.mockResolvedValue(undefined);

      await service.reportResult(build.id, token, { status: "succeeded", digest: PUSHED_DIGEST });

      expect(appBuildRepository.transition).toHaveBeenCalledTimes(1);
      expect(appBuildRepository.transition).toHaveBeenCalledWith(build.id, ["building"], {
        status: "failed",
        error: "The build finished without pushing an image.",
        finishedAt: NOW
      });
      expect(runtime.stopBuild).toHaveBeenCalledWith(app, "build-lease-7");
      expect(advanceStepsQueuedBy(jobQueueService)).toEqual([]);
      expectImagePruneQueued(jobQueueService, app.id);
    });

    it("fails a succeeded build whose image is over the image limit, without deploying it, and stops its lease", async () => {
      freezeTime(NOW);
      const app = createApp();
      const { build, token } = reportingBuild({ appId: app.id, status: "building", buildRef: "build-lease-12" });
      const { service, appBuildRepository, imageRegistryService, jobQueueService, runtime, unscopedUserWalletRepository } = setup({
        build,
        app,
        wallet: createUserWallet({ organizationId: app.organizationId, isTrialing: false })
      });
      imageRegistryService.findPushedImage.mockResolvedValue({
        reference: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc`,
        digest: PUSHED_DIGEST,
        bytes: 10 * GB + 1
      });

      await service.reportResult(build.id, token, { status: "succeeded", digest: PUSHED_DIGEST });

      expect(unscopedUserWalletRepository.findOneByOrganizationId).toHaveBeenCalledWith(app.organizationId);
      expect(appBuildRepository.transition).toHaveBeenCalledTimes(1);
      expect(appBuildRepository.transition).toHaveBeenCalledWith(build.id, ["building"], {
        status: "failed",
        error:
          "The image this build pushed is 10.1 GB, over the 10 GB image limit. Make the image smaller, for example by leaving build tools, test data and caches out of it.",
        finishedAt: NOW
      });
      expect(runtime.stopBuild).toHaveBeenCalledWith(app, "build-lease-12");
      expect(advanceStepsQueuedBy(jobQueueService)).toEqual([]);
      expectImagePruneQueued(jobQueueService, app.id);
    });

    it("fails a free trial's build whose image is over the trial's image limit and names the limit credits would raise it to", async () => {
      const app = createApp();
      const { build, token } = reportingBuild({ appId: app.id, status: "building" });
      const { service, appBuildRepository, imageRegistryService } = setup({
        build,
        app,
        wallet: createUserWallet({ isTrialing: true }),
        config: { GIT_DEPLOYMENTS_MAX_TRIAL_IMAGE_MB: 512, GIT_DEPLOYMENTS_MAX_IMAGE_MB: 4096 }
      });
      imageRegistryService.findPushedImage.mockResolvedValue({
        reference: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc`,
        digest: PUSHED_DIGEST,
        bytes: 600 * MB
      });

      await service.reportResult(build.id, token, { status: "succeeded", digest: PUSHED_DIGEST });

      expect(appBuildRepository.transition).toHaveBeenCalledWith(
        build.id,
        ["building"],
        expect.objectContaining({
          status: "failed",
          error:
            "The image this build pushed is 600 MB, over the 512 MB image limit of a free trial. Make the image smaller, or add credits to your account to raise the limit to 4 GB."
        })
      );
    });

    it("deploys a free trial's image of exactly the trial's image limit", async () => {
      const app = createApp();
      const { build, token } = reportingBuild({ appId: app.id, status: "building" });
      const image = `${REGISTRY_HOST}/apps/${app.id}@sha256:abc`;
      const { service, appBuildRepository, imageRegistryService } = setup({
        build,
        app,
        wallet: createUserWallet({ isTrialing: true }),
        config: { GIT_DEPLOYMENTS_MAX_TRIAL_IMAGE_MB: 512 }
      });
      imageRegistryService.findPushedImage.mockResolvedValue({ reference: image, digest: PUSHED_DIGEST, bytes: 512 * MB });

      await service.reportResult(build.id, token, { status: "succeeded", digest: PUSHED_DIGEST });

      expect(appBuildRepository.transition).toHaveBeenCalledWith(build.id, ["building"], { status: "deploying", image });
    });

    it("deploys an image over the trial's image limit for an App whose wallet is not on a trial", async () => {
      const app = createApp();
      const { build, token } = reportingBuild({ appId: app.id, status: "building" });
      const image = `${REGISTRY_HOST}/apps/${app.id}@sha256:abc`;
      const { service, appBuildRepository, imageRegistryService } = setup({
        build,
        app,
        wallet: createUserWallet({ isTrialing: false }),
        config: { GIT_DEPLOYMENTS_MAX_TRIAL_IMAGE_MB: 512, GIT_DEPLOYMENTS_MAX_IMAGE_MB: 1024 }
      });
      imageRegistryService.findPushedImage.mockResolvedValue({ reference: image, digest: PUSHED_DIGEST, bytes: 1024 * MB });

      await service.reportResult(build.id, token, { status: "succeeded", digest: PUSHED_DIGEST });

      expect(appBuildRepository.transition).toHaveBeenCalledWith(build.id, ["building"], { status: "deploying", image });
    });

    it("holds an App with no wallet to the stricter image limit of a free trial", async () => {
      const app = createApp();
      const { build, token } = reportingBuild({ appId: app.id, status: "building" });
      const { service, appBuildRepository, imageRegistryService } = setup({
        build,
        app,
        wallet: undefined,
        config: { GIT_DEPLOYMENTS_MAX_TRIAL_IMAGE_MB: 512, GIT_DEPLOYMENTS_MAX_IMAGE_MB: 1024 }
      });
      imageRegistryService.findPushedImage.mockResolvedValue({
        reference: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc`,
        digest: PUSHED_DIGEST,
        bytes: 600 * MB
      });

      await service.reportResult(build.id, token, { status: "succeeded", digest: PUSHED_DIGEST });

      expect(appBuildRepository.transition).toHaveBeenCalledWith(
        build.id,
        ["building"],
        expect.objectContaining({ status: "failed", error: expect.stringContaining("over the 512 MB image limit of a free trial") })
      );
    });

    it("holds an App whose wallet does not say whether it is on a trial to the image limit of a free trial", async () => {
      const app = createApp();
      const { build, token } = reportingBuild({ appId: app.id, status: "building" });
      const { service, appBuildRepository, imageRegistryService } = setup({
        build,
        app,
        wallet: createUserWallet({ isTrialing: null }),
        config: { GIT_DEPLOYMENTS_MAX_TRIAL_IMAGE_MB: 512, GIT_DEPLOYMENTS_MAX_IMAGE_MB: 1024 }
      });
      imageRegistryService.findPushedImage.mockResolvedValue({
        reference: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc`,
        digest: PUSHED_DIGEST,
        bytes: 600 * MB
      });

      await service.reportResult(build.id, token, { status: "succeeded", digest: PUSHED_DIGEST });

      expect(appBuildRepository.transition).toHaveBeenCalledWith(build.id, ["building"], expect.objectContaining({ status: "failed" }));
    });

    it("fails a succeeded build whose image the registry cannot measure, without deploying it, and stops its lease", async () => {
      freezeTime(NOW);
      const app = createApp();
      const { build, token } = reportingBuild({ appId: app.id, status: "building", buildRef: "build-lease-13" });
      const { service, appBuildRepository, imageRegistryService, jobQueueService, runtime, userWalletRepository } = setup({ build, app });
      imageRegistryService.findPushedImage.mockResolvedValue({
        reference: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc`,
        digest: PUSHED_DIGEST,
        bytes: undefined
      });

      await service.reportResult(build.id, token, { status: "succeeded", digest: PUSHED_DIGEST });

      expect(appBuildRepository.transition).toHaveBeenCalledTimes(1);
      expect(appBuildRepository.transition).toHaveBeenCalledWith(build.id, ["building"], {
        status: "failed",
        error: IMAGE_SIZE_UNKNOWN_MESSAGE,
        finishedAt: NOW
      });
      expect(runtime.stopBuild).toHaveBeenCalledWith(app, "build-lease-13");
      expect(advanceStepsQueuedBy(jobQueueService)).toEqual([]);
      expectImagePruneQueued(jobQueueService, app.id);
      expect(userWalletRepository.unscoped).not.toHaveBeenCalled();
    });

    it("looks up no wallet for a build whose App was deleted", async () => {
      const { build, token } = reportingBuild({ status: "building" });
      const { service, userWalletRepository, imageRegistryService } = setup({ build, app: undefined });
      imageRegistryService.findPushedImage.mockResolvedValue({
        reference: `${REGISTRY_HOST}/apps/${build.appId}@sha256:abc`,
        digest: PUSHED_DIGEST,
        bytes: MB
      });

      await service.reportResult(build.id, token, { status: "succeeded", digest: PUSHED_DIGEST });

      expect(userWalletRepository.unscoped).not.toHaveBeenCalled();
    });

    it("fails a build that reports failure without asking the registry, and stops its lease", async () => {
      freezeTime(NOW);
      const app = createApp();
      const { build, token } = reportingBuild({ appId: app.id, status: "building", buildRef: "build-lease-8" });
      const { service, appBuildRepository, imageRegistryService, jobQueueService, runtime } = setup({ build, app });
      imageRegistryService.findPushedImage.mockResolvedValue({ reference: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc`, digest: PUSHED_DIGEST, bytes: MB });

      await service.reportResult(build.id, token, { status: "failed" });

      expect(imageRegistryService.findPushedImage).not.toHaveBeenCalled();
      expect(appBuildRepository.transition).toHaveBeenCalledWith(build.id, ["building"], {
        status: "failed",
        error: "The build failed. The build log shows what went wrong.",
        finishedAt: NOW
      });
      expect(runtime.stopBuild).toHaveBeenCalledWith(app, "build-lease-8");
      expect(advanceStepsQueuedBy(jobQueueService)).toEqual([]);
      expectImagePruneQueued(jobQueueService, app.id);
    });

    it("stops no lease for a failed build whose lease was never recorded", async () => {
      const { build, token } = reportingBuild({ status: "building", buildRef: null });
      const { service, unscopedAppRepository, runtime } = setup({ build, app: createApp({ id: build.appId }) });

      await service.reportResult(build.id, token, { status: "failed" });

      expect(unscopedAppRepository.findById).not.toHaveBeenCalled();
      expect(runtime.stopBuild).not.toHaveBeenCalled();
    });

    it("stops no lease for a failed build whose app was deleted", async () => {
      const { build, token } = reportingBuild({ status: "building", buildRef: "build-lease-9" });
      const { service, unscopedAppRepository, runtime } = setup({ build, app: undefined });

      await service.reportResult(build.id, token, { status: "failed" });

      expect(unscopedAppRepository.findById).toHaveBeenCalledWith(build.appId);
      expect(runtime.stopBuild).not.toHaveBeenCalled();
    });

    it("fails the build even when its lease cannot be stopped, and queues another try at stopping it a minute later", async () => {
      freezeTime(NOW);
      const app = createApp();
      const { build, token } = reportingBuild({ appId: app.id, status: "building", buildRef: "build-lease-10" });
      const { service, appBuildRepository, runtime, jobQueueService } = setup({ build, app });
      runtime.stopBuild.mockRejectedValue(new Error("provider unreachable"));

      await service.reportResult(build.id, token, { status: "failed" });

      expect(appBuildRepository.transition).toHaveBeenCalledWith(build.id, ["building"], expect.objectContaining({ status: "failed" }));
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new AdvanceAppBuild({ buildId: build.id, step: "stop", buildRef: "build-lease-10" }), {
        startAfter: new Date("2026-12-01T10:01:00.000Z")
      });
    });

    it("ignores a result for a build that is no longer building", async () => {
      const { build, token } = reportingBuild({ status: "cancelled", buildRef: "build-lease-11" });
      const { service, appBuildRepository, imageRegistryService, runtime } = setup({ build, app: createApp({ id: build.appId }) });

      await service.reportResult(build.id, token, { status: "succeeded", digest: PUSHED_DIGEST });

      expect(imageRegistryService.findPushedImage).not.toHaveBeenCalled();
      expect(appBuildRepository.transition).not.toHaveBeenCalled();
      expect(runtime.stopBuild).not.toHaveBeenCalled();
    });
  });

  describe("deploy", () => {
    it("stops the build lease, deploys the image, records the deployment and watches it until the deploy deadline", async () => {
      freezeTime(NOW);
      const app = createApp({ productionDeploymentRef: null });
      const build = createAppBuild({ appId: app.id, status: "deploying", image: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc`, buildRef: "build-lease-12" });
      const { service, runtime, unscopedAppRepository, jobQueueService, appBuildRepository, registryCredentials } = setup({
        build,
        app,
        config: { GIT_DEPLOYMENTS_DEPLOY_TIMEOUT_MINUTES: 10 }
      });
      runtime.deploy.mockResolvedValue("1234567");

      await service.deploy(build.id);

      expect(runtime.stopBuild).toHaveBeenCalledWith(app, "build-lease-12");
      expect(runtime.deploy).toHaveBeenCalledWith(app, { image: build.image, credentials: registryCredentials });
      expect(runtime.stopBuild.mock.invocationCallOrder[0]).toBeLessThan(runtime.deploy.mock.invocationCallOrder[0]);
      expect(unscopedAppRepository.updateById).toHaveBeenCalledWith(app.id, { productionDeploymentRef: "1234567" });
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new AdvanceAppBuild({ buildId: build.id, step: "watch", deadline: "2026-12-01T10:10:00.000Z" }), {
        startAfter: new Date("2026-12-01T10:00:05.000Z")
      });
      expect(appBuildRepository.transition).not.toHaveBeenCalled();
    });

    it("deploys with a pull credential committed for the App before its lock is taken", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying", image: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc` });
      const { service, runtime, imageRegistryService, txService, unscopedAppRepository } = setup({ build, app });
      const credentialId = faker.string.uuid();
      const pullCredentials = { host: REGISTRY_HOST, username: `pull_${credentialId}`, password: faker.string.alphanumeric(43) };
      imageRegistryService.issuePullCredentials.mockResolvedValue({ credentials: pullCredentials, credentialId });
      runtime.deploy.mockResolvedValue("1234567");

      await service.deploy(build.id);

      expect(imageRegistryService.issuePullCredentials).toHaveBeenCalledWith(app.id);
      expect(txService.outsideTransaction).toHaveBeenCalledTimes(2);
      expect(txService.outsideTransaction.mock.invocationCallOrder[0]).toBeLessThan(imageRegistryService.issuePullCredentials.mock.invocationCallOrder[0]);
      expect(imageRegistryService.issuePullCredentials.mock.invocationCallOrder[0]).toBeLessThan(txService.outsideTransaction.mock.invocationCallOrder[1]);
      expect(imageRegistryService.issuePullCredentials.mock.invocationCallOrder[0]).toBeLessThan(unscopedAppRepository.lockById.mock.invocationCallOrder[0]);
      expect(runtime.deploy).toHaveBeenCalledWith(app, { image: build.image, credentials: pullCredentials });
    });

    it("records the pull credential the deployment now holds and revokes every other one of the App, once the runtime took it", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying", image: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc` });
      const { service, runtime, imageRegistryService, unscopedAppRepository } = setup({ build, app });
      const credentialId = faker.string.uuid();
      imageRegistryService.issuePullCredentials.mockResolvedValue({
        credentials: { host: REGISTRY_HOST, username: `pull_${credentialId}`, password: "s3cret" },
        credentialId
      });
      runtime.deploy.mockResolvedValue("1234567");

      await service.deploy(build.id);

      expect(unscopedAppRepository.updateById).toHaveBeenCalledWith(app.id, { productionDeploymentRef: "1234567", registryCredentialId: credentialId });
      expect(imageRegistryService.revokePullCredentialsOtherThan).toHaveBeenCalledWith(app.id, credentialId);
      expect(runtime.deploy.mock.invocationCallOrder[0]).toBeLessThan(imageRegistryService.revokePullCredentialsOtherThan.mock.invocationCallOrder[0]);
    });

    it("records and revokes nothing while the registry hands out no stored credential", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying", image: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc` });
      const { service, runtime, imageRegistryService, unscopedAppRepository } = setup({ build, app });
      runtime.deploy.mockResolvedValue("1234567");

      await service.deploy(build.id);

      expect(unscopedAppRepository.updateById).toHaveBeenCalledWith(app.id, { productionDeploymentRef: "1234567" });
      expect(imageRegistryService.revokePullCredentialsOtherThan).not.toHaveBeenCalled();
    });

    it("revokes only the pull credential it issued when the runtime refused the deployment, since the App never recorded it", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying", image: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc` });
      const { service, runtime, imageRegistryService } = setup({ build, app });
      const credentialId = faker.string.uuid();
      imageRegistryService.issuePullCredentials.mockResolvedValue({ credentials: undefined, credentialId });
      runtime.deploy.mockRejectedValue(new Error("The provider refused the lease"));

      await service.deploy(build.id);

      expect(imageRegistryService.revokePullCredential).toHaveBeenCalledWith(credentialId);
      expect(imageRegistryService.revokePullCredentialsOtherThan).not.toHaveBeenCalled();
    });

    it("revokes the pull credential it issued when the release is offered again later", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying", image: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc` });
      const { service, runtime, imageRegistryService } = setup({ build, app });
      const credentialId = faker.string.uuid();
      imageRegistryService.issuePullCredentials.mockResolvedValue({ credentials: undefined, credentialId });
      runtime.deploy.mockRejectedValue(new AppRuntimeBusyError("still being created"));

      await service.deploy(build.id);

      expect(imageRegistryService.revokePullCredential).toHaveBeenCalledWith(credentialId);
    });

    it("revokes nothing when the registry handed out no stored credential and the deployment failed", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying", image: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc` });
      const { service, runtime, imageRegistryService } = setup({ build, app });
      runtime.deploy.mockRejectedValue(new Error("The provider refused the lease"));

      await service.deploy(build.id);

      expect(imageRegistryService.revokePullCredential).not.toHaveBeenCalled();
    });

    it("keeps the pull credential it patched into the App's deployment when recording the deploy fails afterwards", async () => {
      freezeTime(NOW);
      const app = createApp({ productionDeploymentRef: "1234567" });
      const build = createAppBuild({ appId: app.id, status: "deploying", image: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc` });
      const { service, runtime, imageRegistryService, unscopedAppRepository, appBuildRepository } = setup({ build, app });
      const credentialId = faker.string.uuid();
      imageRegistryService.issuePullCredentials.mockResolvedValue({ credentials: undefined, credentialId });
      runtime.deploy.mockResolvedValue("1234567");
      unscopedAppRepository.updateById.mockRejectedValue(new Error("connection reset"));

      await service.deploy(build.id);

      expect(imageRegistryService.revokePullCredential).not.toHaveBeenCalled();
      expect(appBuildRepository.transition).toHaveBeenCalledWith(build.id, ["deploying"], {
        status: "failed",
        error: "The deployment could not be updated: connection reset",
        finishedAt: NOW
      });
    });

    it("revokes the pull credential a new deployment took when recording the deploy fails afterwards, since the App never tracks that deployment", async () => {
      const app = createApp({ productionDeploymentRef: "1234567" });
      const build = createAppBuild({ appId: app.id, status: "deploying", image: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc` });
      const { service, runtime, imageRegistryService, unscopedAppRepository } = setup({ build, app });
      const credentialId = faker.string.uuid();
      imageRegistryService.issuePullCredentials.mockResolvedValue({ credentials: undefined, credentialId });
      runtime.deploy.mockResolvedValue("7654321");
      unscopedAppRepository.updateById.mockRejectedValue(new Error("connection reset"));

      await service.deploy(build.id);

      expect(imageRegistryService.revokePullCredential).toHaveBeenCalledWith(credentialId);
    });

    it("deploys a little later, with a credential of its own, when an overlapping run revoked the one it issued before it took the lock", async () => {
      freezeTime(NOW);
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying", image: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc` });
      const { service, runtime, imageRegistryService, unscopedAppRepository, appBuildRepository, jobQueueService } = setup({ build, app });
      const credentialId = faker.string.uuid();
      imageRegistryService.issuePullCredentials.mockResolvedValue({ credentials: undefined, credentialId });
      imageRegistryService.isPullCredentialActive.mockResolvedValue(false);

      await service.deploy(build.id);

      expect(imageRegistryService.isPullCredentialActive).toHaveBeenCalledWith(credentialId);
      expect(unscopedAppRepository.lockById.mock.invocationCallOrder[0]).toBeLessThan(imageRegistryService.isPullCredentialActive.mock.invocationCallOrder[0]);
      expect(runtime.deploy).not.toHaveBeenCalled();
      expect(unscopedAppRepository.updateById).not.toHaveBeenCalled();
      expect(appBuildRepository.transition).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).toHaveBeenCalledTimes(1);
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new AdvanceAppBuild({ buildId: build.id, step: "deploy" }), {
        startAfter: new Date("2026-12-01T10:00:05.000Z")
      });
    });

    it("deploys a rollback, which has no build lease, without stopping anything", async () => {
      const app = createApp();
      const build = createAppBuild({
        appId: app.id,
        trigger: "rollback",
        status: "deploying",
        image: `${REGISTRY_HOST}/apps/${app.id}@sha256:def`,
        buildRef: null
      });
      const { service, runtime } = setup({ build, app });
      runtime.deploy.mockResolvedValue("1234567");

      await service.deploy(build.id);

      expect(runtime.stopBuild).not.toHaveBeenCalled();
      expect(runtime.deploy).toHaveBeenCalledWith(app, expect.objectContaining({ image: build.image }));
    });

    it("deploys even when the build lease cannot be stopped", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying", image: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc`, buildRef: "build-lease-13" });
      const { service, runtime, jobQueueService } = setup({ build, app });
      runtime.stopBuild.mockRejectedValue(new Error("provider unreachable"));
      runtime.deploy.mockResolvedValue("1234567");

      await service.deploy(build.id);

      expect(runtime.deploy).toHaveBeenCalledTimes(1);
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new AdvanceAppBuild({ buildId: build.id, step: "stop", buildRef: "build-lease-13" }), {
        startAfter: expect.any(Date)
      });
    });

    it("fails the build with the reason the runtime gave when the deployment cannot be updated", async () => {
      freezeTime(NOW);
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying", image: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc` });
      const { service, runtime, appBuildRepository, unscopedAppRepository, jobQueueService } = setup({ build, app });
      runtime.deploy.mockRejectedValue(new Error("no bids received"));

      await service.deploy(build.id);

      expect(appBuildRepository.transition).toHaveBeenCalledWith(build.id, ["deploying"], {
        status: "failed",
        error: "The deployment could not be updated: no bids received",
        finishedAt: NOW
      });
      expect(unscopedAppRepository.updateById).not.toHaveBeenCalled();
      expect(advanceStepsQueuedBy(jobQueueService)).toEqual([]);
      expectImagePruneQueued(jobQueueService, app.id);
    });

    it("holds the app's lock while the runtime changes production, outside the transaction", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying", image: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc` });
      const { service, runtime, unscopedAppRepository, txService } = setup({ build, app });
      runtime.deploy.mockResolvedValue("1234567");

      await service.deploy(build.id);

      expect(unscopedAppRepository.lockById).toHaveBeenCalledWith(app.id);
      expect(unscopedAppRepository.lockById.mock.invocationCallOrder[0]).toBeLessThan(runtime.deploy.mock.invocationCallOrder[0]);
      expect(txService.outsideTransaction).toHaveBeenCalledTimes(2);
      expect(txService.outsideTransaction.mock.invocationCallOrder[1]).toBeLessThan(runtime.deploy.mock.invocationCallOrder[0]);
    });

    it("deploys the app as it reads under the lock", async () => {
      const app = createApp({ productionDeploymentRef: null });
      const locked = { ...app, productionDeploymentRef: "7654321" };
      const build = createAppBuild({ appId: app.id, status: "deploying", image: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc` });
      const { service, runtime, unscopedAppRepository } = setup({ build, app });
      unscopedAppRepository.lockById.mockResolvedValue(locked);
      runtime.deploy.mockResolvedValue("7654321");

      await service.deploy(build.id);

      expect(runtime.deploy).toHaveBeenCalledWith(locked, expect.objectContaining({ image: build.image }));
    });

    it("changes nothing for a build superseded while it waited for the lock", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying", image: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc` });
      const { service, runtime, appBuildRepository, unscopedAppRepository, jobQueueService } = setup({ build, app });
      appBuildRepository.findById.mockResolvedValueOnce(build).mockResolvedValueOnce({ ...build, status: "cancelled" });

      await service.deploy(build.id);

      expect(runtime.deploy).not.toHaveBeenCalled();
      expect(unscopedAppRepository.updateById).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("changes nothing for a build whose image is gone once it holds the lock", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying", image: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc` });
      const { service, runtime, appBuildRepository } = setup({ build, app });
      appBuildRepository.findById.mockResolvedValueOnce(build).mockResolvedValueOnce({ ...build, image: null });

      await service.deploy(build.id);

      expect(runtime.deploy).not.toHaveBeenCalled();
    });

    it("changes nothing for an app removed while the build waited for the lock", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying", image: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc` });
      const { service, runtime, unscopedAppRepository } = setup({ build, app });
      unscopedAppRepository.lockById.mockResolvedValue(undefined);

      await service.deploy(build.id);

      expect(runtime.deploy).not.toHaveBeenCalled();
      expect(unscopedAppRepository.updateById).not.toHaveBeenCalled();
    });

    it("offers the release again a little later while the runtime is busy with an earlier change", async () => {
      freezeTime(NOW);
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying", image: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc` });
      const { service, runtime, appBuildRepository, jobQueueService } = setup({ build, app });
      runtime.deploy.mockRejectedValue(new AppRuntimeBusyError("still being created"));

      await service.deploy(build.id);

      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new AdvanceAppBuild({ buildId: build.id, step: "deploy" }), {
        startAfter: new Date("2026-12-01T10:00:05.000Z")
      });
      expect(appBuildRepository.transition).not.toHaveBeenCalled();
    });

    it("deploys a little later when another change holds the App for too long", async () => {
      freezeTime(NOW);
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying", image: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc` });
      const { service, runtime, appBuildRepository, unscopedAppRepository, jobQueueService } = setup({ build, app });
      unscopedAppRepository.lockById.mockRejectedValue(appBusy());

      await service.deploy(build.id);

      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new AdvanceAppBuild({ buildId: build.id, step: "deploy" }), {
        startAfter: new Date("2026-12-01T10:00:05.000Z")
      });
      expect(runtime.deploy).not.toHaveBeenCalled();
      expect(appBuildRepository.transition).not.toHaveBeenCalled();
    });

    it("does nothing for a build that no longer exists", async () => {
      const { service, runtime } = setup({ build: undefined, app: createApp() });

      await service.deploy(faker.string.uuid());

      expect(runtime.deploy).not.toHaveBeenCalled();
    });

    it("does nothing for a build that is not deploying", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "cancelled", image: `${REGISTRY_HOST}/apps/${app.id}@sha256:abc`, buildRef: "build-lease-14" });
      const { service, runtime, unscopedAppRepository } = setup({ build, app });

      await service.deploy(build.id);

      expect(unscopedAppRepository.findById).not.toHaveBeenCalled();
      expect(runtime.stopBuild).not.toHaveBeenCalled();
      expect(runtime.deploy).not.toHaveBeenCalled();
    });

    it("does nothing for a build without an image", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying", image: null, buildRef: "build-lease-15" });
      const { service, runtime } = setup({ build, app });

      await service.deploy(build.id);

      expect(runtime.stopBuild).not.toHaveBeenCalled();
      expect(runtime.deploy).not.toHaveBeenCalled();
    });

    it("does nothing for a build whose app was deleted", async () => {
      const build = createAppBuild({ status: "deploying", image: `${REGISTRY_HOST}/apps/x@sha256:abc`, buildRef: "build-lease-16" });
      const { service, runtime } = setup({ build, app: undefined });

      await service.deploy(build.id);

      expect(runtime.stopBuild).not.toHaveBeenCalled();
      expect(runtime.deploy).not.toHaveBeenCalled();
    });
  });

  describe("watch", () => {
    it("marks a build ready and points production at it once the deployment is ready", async () => {
      freezeTime(NOW);
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying" });
      const { service, runtime, appBuildRepository, unscopedAppRepository, txService, jobQueueService } = setup({ build, app });
      runtime.getStatus.mockResolvedValue({ state: "ready", url: "http://abc.ingress.example.com" });

      await service.watch(build.id, "2026-12-01T10:10:00.000Z");

      expect(runtime.getStatus).toHaveBeenCalledWith(app);
      expect(txService.transaction).toHaveBeenCalledTimes(1);
      expect(appBuildRepository.transition).toHaveBeenCalledWith(build.id, ["deploying"], { status: "ready", finishedAt: NOW });
      expect(unscopedAppRepository.updateById).toHaveBeenCalledWith(app.id, { productionBuildId: build.id, productionUrl: "http://abc.ingress.example.com" });
      expect(advanceStepsQueuedBy(jobQueueService)).toEqual([]);
      expectImagePruneQueued(jobQueueService, app.id);
    });

    it("takes the App's lock before marking the build ready", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying" });
      const { service, runtime, appBuildRepository, unscopedAppRepository } = setup({ build, app });
      runtime.getStatus.mockResolvedValue({ state: "ready", url: "http://abc.ingress.example.com" });

      await service.watch(build.id, "2026-12-01T10:10:00.000Z");

      expect(unscopedAppRepository.lockById).toHaveBeenCalledWith(app.id);
      expect(unscopedAppRepository.lockById.mock.invocationCallOrder[0]).toBeLessThan(appBuildRepository.transition.mock.invocationCallOrder[0]);
    });

    it("leaves the build alone when its App was deleted while the deployment became ready", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying" });
      const { service, runtime, appBuildRepository, unscopedAppRepository } = setup({ build, app });
      runtime.getStatus.mockResolvedValue({ state: "ready", url: "http://abc.ingress.example.com" });
      unscopedAppRepository.lockById.mockResolvedValue(undefined);

      await service.watch(build.id, "2026-12-01T10:10:00.000Z");

      expect(appBuildRepository.transition).not.toHaveBeenCalled();
      expect(unscopedAppRepository.updateById).not.toHaveBeenCalled();
    });

    it("watches again a little later when another change holds the App for too long", async () => {
      freezeTime(NOW);
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying" });
      const { service, runtime, appBuildRepository, unscopedAppRepository, jobQueueService } = setup({ build, app });
      runtime.getStatus.mockResolvedValue({ state: "ready", url: "http://abc.ingress.example.com" });
      unscopedAppRepository.lockById.mockRejectedValue(appBusy());

      await service.watch(build.id, "2026-12-01T10:10:00.000Z");

      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new AdvanceAppBuild({ buildId: build.id, step: "watch", deadline: "2026-12-01T10:10:00.000Z" }), {
        startAfter: new Date("2026-12-01T10:00:05.000Z")
      });
      expect(appBuildRepository.transition).not.toHaveBeenCalled();
    });

    it("fails the watch when the App cannot be locked for another reason", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying" });
      const { service, runtime, unscopedAppRepository, jobQueueService } = setup({ build, app });
      runtime.getStatus.mockResolvedValue({ state: "ready", url: "http://abc.ingress.example.com" });
      unscopedAppRepository.lockById.mockRejectedValue(new Error("connection lost"));

      await expect(service.watch(build.id, "2026-12-01T10:10:00.000Z")).rejects.toThrow("connection lost");

      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("leaves production alone when the build was cancelled before it became ready", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying" });
      const { service, runtime, appBuildRepository, unscopedAppRepository } = setup({ build, app });
      runtime.getStatus.mockResolvedValue({ state: "ready", url: "http://abc.ingress.example.com" });
      appBuildRepository.transition.mockResolvedValue(undefined);

      await service.watch(build.id, "2026-12-01T10:10:00.000Z");

      expect(unscopedAppRepository.updateById).not.toHaveBeenCalled();
    });

    it("fails the build when the app stopped before it became ready", async () => {
      freezeTime(NOW);
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying" });
      const { service, runtime, appBuildRepository, jobQueueService } = setup({ build, app });
      runtime.getStatus.mockResolvedValue({ state: "gone" });

      await service.watch(build.id, "2026-12-01T10:10:00.000Z");

      expect(appBuildRepository.transition).toHaveBeenCalledWith(build.id, ["deploying"], {
        status: "failed",
        error: "The app stopped before it became ready. Check that it listens on the port set for this App.",
        finishedAt: NOW
      });
      expect(advanceStepsQueuedBy(jobQueueService)).toEqual([]);
      expectImagePruneQueued(jobQueueService, app.id);
    });

    it("watches again a little later while the deployment is pending before the deadline", async () => {
      freezeTime(new Date("2026-12-01T10:09:59.999Z"));
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying" });
      const { service, runtime, appBuildRepository, jobQueueService } = setup({ build, app });
      runtime.getStatus.mockResolvedValue({ state: "pending" });

      await service.watch(build.id, "2026-12-01T10:10:00.000Z");

      expect(appBuildRepository.transition).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new AdvanceAppBuild({ buildId: build.id, step: "watch", deadline: "2026-12-01T10:10:00.000Z" }), {
        startAfter: new Date("2026-12-01T10:10:04.999Z")
      });
    });

    it("fails the build when the deployment is still pending at the deadline", async () => {
      const deadline = new Date("2026-12-01T10:10:00.000Z");
      freezeTime(deadline);
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying" });
      const { service, runtime, appBuildRepository, jobQueueService } = setup({ build, app });
      runtime.getStatus.mockResolvedValue({ state: "pending" });

      await service.watch(build.id, deadline.toISOString());

      expect(appBuildRepository.transition).toHaveBeenCalledWith(build.id, ["deploying"], {
        status: "failed",
        error: "The deployment did not become ready in time.",
        finishedAt: deadline
      });
      expect(advanceStepsQueuedBy(jobQueueService)).toEqual([]);
      expectImagePruneQueued(jobQueueService, app.id);
    });

    it("does nothing for a watch scheduled without a deadline", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying" });
      const { service, runtime } = setup({ build, app });

      await service.watch(build.id, undefined);

      expect(runtime.getStatus).not.toHaveBeenCalled();
    });

    it("does nothing for a build that no longer exists", async () => {
      const { service, runtime } = setup({ build: undefined, app: createApp() });

      await service.watch(faker.string.uuid(), "2026-12-01T10:10:00.000Z");

      expect(runtime.getStatus).not.toHaveBeenCalled();
    });

    it("does nothing for a build that is no longer deploying", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "cancelled" });
      const { service, runtime, unscopedAppRepository } = setup({ build, app });

      await service.watch(build.id, "2026-12-01T10:10:00.000Z");

      expect(unscopedAppRepository.findById).not.toHaveBeenCalled();
      expect(runtime.getStatus).not.toHaveBeenCalled();
    });

    it("does nothing for a build whose app was deleted", async () => {
      const build = createAppBuild({ status: "deploying" });
      const { service, runtime } = setup({ build, app: undefined });

      await service.watch(build.id, "2026-12-01T10:10:00.000Z");

      expect(runtime.getStatus).not.toHaveBeenCalled();
    });
  });

  describe("expire", () => {
    it("fails a build that is still building at its time limit and stops its lease", async () => {
      freezeTime(NOW);
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "building", buildRef: "build-lease-17" });
      const { service, appBuildRepository, runtime } = setup({ build, app, config: { GIT_DEPLOYMENTS_BUILD_TIMEOUT_MINUTES: 25 } });

      await service.expire(build.id);

      expect(appBuildRepository.transition).toHaveBeenCalledWith(build.id, ["building"], {
        status: "failed",
        error: "The build reached its time limit of 25 minutes.",
        finishedAt: NOW
      });
      expect(runtime.stopBuild).toHaveBeenCalledWith(app, "build-lease-17");
    });

    it("logs the expiry as an interrupted build so the team can count it", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "building", buildRef: "build-lease-26" });
      const { service, logger } = setup({ build, app });

      await service.expire(build.id);

      expect(logger.warn).toHaveBeenCalledWith({
        event: "APP_BUILD_INTERRUPTED",
        appId: app.id,
        buildId: build.id,
        buildRef: "build-lease-26",
        reason: "time_limit"
      });
    });

    it("logs nothing when the build ended on its own just before its time limit", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "building", buildRef: "build-lease-27" });
      const { service, appBuildRepository, logger } = setup({ build, app });
      appBuildRepository.transition.mockResolvedValue(undefined);

      await service.expire(build.id);

      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("leaves a build that moved past building alone", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying", buildRef: "build-lease-18" });
      const { service, appBuildRepository, runtime } = setup({ build, app });

      await service.expire(build.id);

      expect(appBuildRepository.transition).not.toHaveBeenCalled();
      expect(runtime.stopBuild).not.toHaveBeenCalled();
    });

    it("does nothing for a build that no longer exists", async () => {
      const { service, appBuildRepository } = setup({ build: undefined });

      await service.expire(faker.string.uuid());

      expect(appBuildRepository.transition).not.toHaveBeenCalled();
    });
  });

  describe("check", () => {
    it("fails a build whose lease ended under it as interrupted, stops what is left of it and logs it", async () => {
      freezeTime(NOW);
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "building", buildRef: "build-lease-30", logsReceivedBytes: 120, updatedAt: NOW });
      const { service, appBuildRepository, runtime, jobQueueService, logger } = setup({ build, app });
      runtime.getBuildState.mockResolvedValue("gone");

      await service.check(build.id);

      expect(runtime.getBuildState).toHaveBeenCalledWith(app, "build-lease-30");
      expect(appBuildRepository.transition).toHaveBeenCalledWith(build.id, ["building"], {
        status: "failed",
        error: "The build was interrupted because the provider running it ended its lease. Your code did not cause this; deploy again to retry.",
        finishedAt: NOW
      });
      expect(runtime.stopBuild).toHaveBeenCalledWith(app, "build-lease-30");
      expect(logger.warn).toHaveBeenCalledWith({
        event: "APP_BUILD_INTERRUPTED",
        appId: app.id,
        buildId: build.id,
        buildRef: "build-lease-30",
        reason: "lease_closed"
      });
      expect(advanceStepsQueuedBy(jobQueueService)).toEqual([]);
      expectImagePruneQueued(jobQueueService, app.id);
    });

    it("fails a build whose runner has not reported for five minutes as interrupted and stops its lease", async () => {
      freezeTime(NOW);
      const app = createApp();
      const build = createAppBuild({
        appId: app.id,
        status: "building",
        buildRef: "build-lease-31",
        logsReceivedBytes: 1,
        updatedAt: new Date("2026-12-01T09:55:00.000Z")
      });
      const { service, appBuildRepository, runtime, jobQueueService, logger } = setup({ build, app });

      await service.check(build.id);

      expect(appBuildRepository.transition).toHaveBeenCalledWith(build.id, ["building"], {
        status: "failed",
        error: "The build was interrupted because the machine running it stopped responding. Your code did not cause this; deploy again to retry.",
        finishedAt: NOW
      });
      expect(runtime.stopBuild).toHaveBeenCalledWith(app, "build-lease-31");
      expect(logger.warn).toHaveBeenCalledWith({
        event: "APP_BUILD_INTERRUPTED",
        appId: app.id,
        buildId: build.id,
        buildRef: "build-lease-31",
        reason: "runner_silent"
      });
      expect(advanceStepsQueuedBy(jobQueueService)).toEqual([]);
      expectImagePruneQueued(jobQueueService, app.id);
    });

    it("checks a build whose runner reported less than five minutes ago again a minute later", async () => {
      freezeTime(NOW);
      const app = createApp();
      const build = createAppBuild({
        appId: app.id,
        status: "building",
        buildRef: "build-lease-32",
        logsReceivedBytes: 1,
        updatedAt: new Date("2026-12-01T09:55:00.001Z")
      });
      const { service, appBuildRepository, jobQueueService } = setup({ build, app });

      await service.check(build.id);

      expect(appBuildRepository.transition).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new AdvanceAppBuild({ buildId: build.id, step: "check" }), {
        startAfter: new Date("2026-12-01T10:01:00.000Z")
      });
    });

    it("gives a runner that has not reported yet fifteen minutes to come up", async () => {
      freezeTime(NOW);
      const app = createApp();
      const build = createAppBuild({
        appId: app.id,
        status: "building",
        buildRef: "build-lease-33",
        logsReceivedBytes: 0,
        updatedAt: new Date("2026-12-01T09:45:00.001Z")
      });
      const { service, appBuildRepository, jobQueueService } = setup({ build, app });

      await service.check(build.id);

      expect(appBuildRepository.transition).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new AdvanceAppBuild({ buildId: build.id, step: "check" }), expect.anything());
    });

    it("fails a build whose runner has not reported anything fifteen minutes after it started", async () => {
      freezeTime(NOW);
      const app = createApp();
      const build = createAppBuild({
        appId: app.id,
        status: "building",
        buildRef: "build-lease-34",
        logsReceivedBytes: 0,
        updatedAt: new Date("2026-12-01T09:45:00.000Z")
      });
      const { service, appBuildRepository, logger } = setup({ build, app });

      await service.check(build.id);

      expect(appBuildRepository.transition).toHaveBeenCalledWith(build.id, ["building"], {
        status: "failed",
        error: "The build was interrupted because no machine started running it in time. Your code did not cause this; deploy again to retry.",
        finishedAt: NOW
      });
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "APP_BUILD_INTERRUPTED", reason: "runner_never_started" }));
    });

    it("judges a build whose lease was never recorded by its reports alone", async () => {
      freezeTime(NOW);
      const app = createApp();
      const build = createAppBuild({
        appId: app.id,
        status: "building",
        buildRef: null,
        logsReceivedBytes: 0,
        updatedAt: new Date("2026-12-01T09:40:00.000Z")
      });
      const { service, appBuildRepository, unscopedAppRepository, runtime } = setup({ build, app });

      await service.check(build.id);

      expect(unscopedAppRepository.findById).not.toHaveBeenCalled();
      expect(runtime.getBuildState).not.toHaveBeenCalled();
      expect(runtime.stopBuild).not.toHaveBeenCalled();
      expect(appBuildRepository.transition).toHaveBeenCalledWith(build.id, ["building"], expect.objectContaining({ status: "failed" }));
    });

    it("judges a build by its reports alone when its lease cannot be read, and logs the failed read", async () => {
      freezeTime(NOW);
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "building", buildRef: "build-lease-35", logsReceivedBytes: 1, updatedAt: NOW });
      const error = new Error("chain node unreachable");
      const { service, appBuildRepository, runtime, jobQueueService, logger } = setup({ build, app });
      runtime.getBuildState.mockRejectedValue(error);

      await service.check(build.id);

      expect(logger.warn).toHaveBeenCalledWith({ event: "APP_BUILD_LEASE_CHECK_FAILED", buildId: build.id, buildRef: "build-lease-35", error });
      expect(appBuildRepository.transition).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new AdvanceAppBuild({ buildId: build.id, step: "check" }), expect.anything());
    });

    it("reads no lease of a build whose app was deleted", async () => {
      freezeTime(NOW);
      const build = createAppBuild({ status: "building", buildRef: "build-lease-36", logsReceivedBytes: 1, updatedAt: NOW });
      const { service, runtime } = setup({ build, app: undefined });

      await service.check(build.id);

      expect(runtime.getBuildState).not.toHaveBeenCalled();
    });

    it("logs nothing when the build ended on its own while it was being checked", async () => {
      freezeTime(NOW);
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "building", buildRef: "build-lease-37", logsReceivedBytes: 1, updatedAt: NOW });
      const { service, appBuildRepository, runtime, logger } = setup({ build, app });
      runtime.getBuildState.mockResolvedValue("gone");
      appBuildRepository.transition.mockResolvedValue(undefined);

      await service.check(build.id);

      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("stops checking a build that moved past building", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "deploying", buildRef: "build-lease-38" });
      const { service, runtime, jobQueueService } = setup({ build, app });

      await service.check(build.id);

      expect(runtime.getBuildState).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("does nothing for a build that no longer exists", async () => {
      const { service, jobQueueService } = setup({ build: undefined });

      await service.check(faker.string.uuid());

      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });
  });

  describe("stop", () => {
    it("stops the lease named by the step", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "failed", buildRef: "build-lease-40" });
      const { service, runtime } = setup({ build, app });

      await service.stop(build.id, "build-lease-41");

      expect(runtime.stopBuild).toHaveBeenCalledWith(app, "build-lease-41");
    });

    it("lets a failed stop through, so the queue tries again", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "failed", buildRef: "build-lease-42" });
      const { service, runtime } = setup({ build, app });
      runtime.stopBuild.mockRejectedValue(new Error("provider unreachable"));

      await expect(service.stop(build.id, "build-lease-42")).rejects.toThrow("provider unreachable");
    });

    it("does nothing for a step that names no lease", async () => {
      const app = createApp();
      const build = createAppBuild({ appId: app.id, status: "failed" });
      const { service, appBuildRepository, runtime } = setup({ build, app });

      await service.stop(build.id, undefined);

      expect(appBuildRepository.findById).not.toHaveBeenCalled();
      expect(runtime.stopBuild).not.toHaveBeenCalled();
    });

    it("does nothing for a build that no longer exists", async () => {
      const { service, unscopedAppRepository, runtime } = setup({ build: undefined, app: createApp() });

      await service.stop(faker.string.uuid(), "build-lease-43");

      expect(unscopedAppRepository.findById).not.toHaveBeenCalled();
      expect(runtime.stopBuild).not.toHaveBeenCalled();
    });

    it("does nothing for a build whose app was deleted", async () => {
      const build = createAppBuild({ status: "failed", buildRef: "build-lease-44" });
      const { service, runtime } = setup({ build, app: undefined });

      await service.stop(build.id, "build-lease-44");

      expect(runtime.stopBuild).not.toHaveBeenCalled();
    });
  });

  function setup(
    input: {
      build?: AppBuildOutput;
      app?: AppOutput;
      wallet?: UserWalletOutput;
      config?: Partial<GitDeploymentConfig>;
      keepsFinishedBuildsAlive?: boolean;
      insecureRegistryHost?: string;
    } = {}
  ) {
    const appRepository = mock<AppRepository>();
    const unscopedAppRepository = mock<AppRepository>();
    appRepository.unscoped.calledWith("git-deployment-builds").mockReturnValue(unscopedAppRepository);
    unscopedAppRepository.findById.mockResolvedValue(input.app);
    unscopedAppRepository.lockById.mockImplementation(async id => ("app" in input ? input.app : createApp({ id })));
    const appBuildRepository = mock<AppBuildRepository>();
    appBuildRepository.findById.mockResolvedValue(input.build);
    appBuildRepository.appendLogs.mockResolvedValue(true);
    appBuildRepository.transition.mockImplementation(async (id, _from, payload) => createAppBuild({ ...input.build, id, ...payload }));
    const githubInstallationRepository = mock<GithubInstallationRepository>();
    const unscopedGithubInstallationRepository = mock<GithubInstallationRepository>();
    githubInstallationRepository.unscoped.calledWith("git-deployment-builds").mockReturnValue(unscopedGithubInstallationRepository);
    unscopedGithubInstallationRepository.findById.mockImplementation(async id => createGithubInstallation({ id }));
    const userWalletRepository = mock<UserWalletRepository>();
    const unscopedUserWalletRepository = mock<UserWalletRepository>();
    userWalletRepository.unscoped.calledWith("git-deployment-builds").mockReturnValue(unscopedUserWalletRepository);
    unscopedUserWalletRepository.findOneByOrganizationId.mockResolvedValue(input.wallet);
    const githubService = mock<GithubService>();
    githubService.cloneUrl.mockImplementation(({ owner, name }) => `https://github.com/${owner}/${name}.git`);
    githubService.createInstallationToken.mockResolvedValue(faker.string.alphanumeric(40));
    const registryCredentials = { host: REGISTRY_HOST, username: "console-builder", password: faker.internet.password() };
    const imageRegistryService = Object.assign(mock<ImageRegistryService>(), { credentials: registryCredentials, insecureHost: input.insecureRegistryHost });
    imageRegistryService.pushReferenceOf.mockImplementation(({ appId, buildId }) => `${REGISTRY_HOST}/apps/${appId}:${buildId}`);
    imageRegistryService.issueBuildCredentials.mockReturnValue({ credentials: registryCredentials, secretHash: null });
    imageRegistryService.issuePullCredentials.mockResolvedValue({ credentials: registryCredentials, credentialId: null });
    imageRegistryService.isPullCredentialActive.mockResolvedValue(true);
    const jobQueueService = mock<JobQueueService>();
    const committedCallbacks: Array<() => void> = [];
    const txService = mock<TxService>({
      transaction: vi.fn(async callback => {
        const result = await callback();
        committedCallbacks.splice(0).forEach(run => run());
        return result;
      }),
      afterCommit: vi.fn(run => {
        committedCallbacks.push(run);
      }),
      outsideTransaction: vi.fn(async callback => await callback())
    });
    const runtime = mock<AppRuntime>({ keepsFinishedBuildsAlive: input.keepsFinishedBuildsAlive ?? true });
    runtime.startBuild.mockResolvedValue(`build-lease-${faker.string.numeric(6)}`);
    runtime.stopBuild.mockResolvedValue();
    runtime.getBuildState.mockResolvedValue("alive");
    const config: GitDeploymentConfig = {
      ...envSchema.parse({}),
      GIT_DEPLOYMENTS_BUILDER_IMAGE: BUILDER_IMAGE,
      GIT_DEPLOYMENTS_CALLBACK_BASE_URL: CALLBACK_BASE_URL,
      ...input.config
    };
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);

    const service = new AppBuildService(
      appRepository,
      appBuildRepository,
      githubInstallationRepository,
      userWalletRepository,
      githubService,
      imageRegistryService,
      jobQueueService,
      txService,
      mockConfigService<CoreConfigService>({ SERVER_ORIGIN }),
      runtime,
      config,
      createLogger
    );

    return {
      service,
      appRepository,
      unscopedAppRepository,
      appBuildRepository,
      githubInstallationRepository,
      unscopedGithubInstallationRepository,
      userWalletRepository,
      unscopedUserWalletRepository,
      githubService,
      imageRegistryService,
      registryCredentials,
      jobQueueService,
      txService,
      runtime,
      logger,
      createLogger
    };
  }
});

function advanceStepsQueuedBy(jobQueueService: MockProxy<JobQueueService>) {
  return jobQueueService.enqueue.mock.calls.filter(([job]) => job instanceof AdvanceAppBuild);
}

function expectImagePruneQueued(jobQueueService: MockProxy<JobQueueService>, appId: string) {
  expect(jobQueueService.enqueue).toHaveBeenCalledWith(new PruneAppImages({ appId }), {
    singletonKey: `pruneAppImages.${appId}`,
    startAfter: expect.any(Date)
  });
}

function appBusy() {
  return createError(409, "Another change to this Git deployment is still in progress. Try again in a moment.", { errorCode: "app_busy" });
}

function freezeTime(now: Date) {
  vi.useFakeTimers({ now, toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
}

function reportingBuild(overrides: Partial<AppBuildOutput>) {
  const token = faker.string.alphanumeric(43);

  return { token, build: createAppBuild({ ...overrides, reportTokenHash: hashReportToken(token) }) };
}
