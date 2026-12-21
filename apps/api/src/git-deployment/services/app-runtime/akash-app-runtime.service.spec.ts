import type { Deployment } from "@akashnetwork/database/dbSchemas/akash";
import { mock } from "@akashnetwork/dev-config/test/mock";
import { createMongoAbility } from "@casl/ability";
import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "bun:test";
import createError from "http-errors";
import { dump, load } from "js-yaml";

import type { AbilityService } from "@src/auth/services/ability/ability.service";
import type { WalletInitialized } from "@src/billing/repositories/user-wallet/user-wallet.repository";
import type { WalletReaderService } from "@src/billing/services/wallet-reader/wallet-reader.service";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import type { JobPayload, JobQueueService } from "@src/core/services/job-queue/job-queue.service";
import type { GetDeploymentResponse } from "@src/deployment/http-schemas/deployment.schema";
import type { DeploymentRepository } from "@src/deployment/repositories/deployment/deployment.repository";
import { CreateDeployment } from "@src/deployment/services/create-deployment/create-deployment.job";
import type { DeploymentReaderService } from "@src/deployment/services/deployment-reader/deployment-reader.service";
import type { DeploymentWriterService } from "@src/deployment/services/deployment-writer/deployment-writer.service";
import { envSchema, type GitDeploymentConfig } from "@src/git-deployment/config/env.config";
import { appDeploymentSdl, buildLeaseSdl } from "@src/git-deployment/lib/app-sdl/app-sdl";
import { BUILD_RUNNER_SCRIPT, buildRunnerEnv } from "@src/git-deployment/lib/build-runner/build-runner";
import type { OrganizationContextResolver } from "@src/organization/services/organization-context/organization-context.resolver";
import type { AuditorService } from "@src/provider/services/auditors/auditors.service";
import type { UserOutput, UserRepository } from "@src/user/repositories";
import { AkashAppRuntimeService } from "./akash-app-runtime.service";
import { AppRuntimeBusyError } from "./app-runtime";

import { createDeploymentLease, createGetDeploymentResponseData } from "@test/seeders/get-deployment-response.seeder";
import { createApp } from "@test/seeders/git-deployment.seeder";
import { createLeaseStatus } from "@test/seeders/lease-status.seeder";
import { createOrganizationContext } from "@test/seeders/organization-context.seeder";
import { createUser } from "@test/seeders/user.seeder";

const LONG_ENV_VALUE = "a value with spaces that runs well past the eighty characters a YAML line is folded at by default";

describe(AkashAppRuntimeService.name, () => {
  it("keeps a finished build alive until it is stopped", () => {
    const { service } = setup();

    expect(service.keepsFinishedBuildsAlive).toBe(true);
  });

  describe("assertCanStartBuild", () => {
    it("checks that the owner can fund the build lease startBuild would create, in the app's project", async () => {
      const app = createApp();
      const auditors = ["akash1auditor0000000000000000000000000000aa"];
      const { service, deploymentWriterService, user, config } = setup({
        auditors,
        config: { GIT_DEPLOYMENTS_BUILD_CPU: 3, GIT_DEPLOYMENTS_BUILD_MEMORY: "6Gi", GIT_DEPLOYMENTS_BUILD_STORAGE: "40Gi" }
      });

      await service.assertCanStartBuild(app);

      expect(deploymentWriterService.assertCanFundCreate).toHaveBeenCalledWith({
        sdl: dump(
          buildLeaseSdl({
            image: config.GIT_DEPLOYMENTS_BUILDER_IMAGE,
            script: BUILD_RUNNER_SCRIPT,
            env: {},
            resources: { cpu: 3, memory: "6Gi", storage: "40Gi" },
            auditors
          }),
          { lineWidth: -1 }
        ),
        projectId: app.projectId,
        userId: user.id
      });
      expect(deploymentWriterService.createInBackground).not.toHaveBeenCalled();
    });

    it("checks as the owner of the app, with their organization", async () => {
      const app = createApp();
      const { service, executionContextService, organizationContextResolver, user, context } = setup();

      await service.assertCanStartBuild(app);

      expect(organizationContextResolver.resolveBoundTo).toHaveBeenCalledWith(user, app.organizationId);
      expect(executionContextService.set).toHaveBeenCalledWith("CURRENT_USER", user);
      expect(executionContextService.set).toHaveBeenCalledWith("ORGANIZATION_CONTEXT", context);
    });

    it("checks in no project when the app has none", async () => {
      const { service, deploymentWriterService } = setup();

      await service.assertCanStartBuild(createApp({ projectId: null }));

      expect(deploymentWriterService.assertCanFundCreate).toHaveBeenCalledWith(expect.objectContaining({ projectId: undefined }));
    });

    it("checks for an owner whose App is not filed yet", async () => {
      const owner = { userId: faker.string.uuid(), organizationId: faker.string.uuid(), projectId: faker.string.uuid() };
      const { service, deploymentWriterService, userRepository, organizationContextResolver, user } = setup();

      await service.assertCanStartBuild(owner);

      expect(userRepository.findById).toHaveBeenCalledWith(owner.userId);
      expect(organizationContextResolver.resolveBoundTo).toHaveBeenCalledWith(user, owner.organizationId);
      expect(deploymentWriterService.assertCanFundCreate).toHaveBeenCalledWith(expect.objectContaining({ projectId: owner.projectId, userId: user.id }));
    });

    it("refuses to check for an owner who no longer exists", async () => {
      const owner = { userId: faker.string.uuid(), organizationId: faker.string.uuid(), projectId: null };
      const { service, deploymentWriterService } = setup({ user: null });

      await expect(service.assertCanStartBuild(owner)).rejects.toThrow(`User ${owner.userId}, the owner of this App, no longer exists`);
      expect(deploymentWriterService.assertCanFundCreate).not.toHaveBeenCalled();
    });

    it("passes on the refusal of a build the owner cannot fund", async () => {
      const { service, deploymentWriterService } = setup();
      const refusal = createError(402, "Not enough balance to cover the deployment deposit.", { errorCode: "insufficient_balance" });
      deploymentWriterService.assertCanFundCreate.mockRejectedValue(refusal);

      await expect(service.assertCanStartBuild(createApp())).rejects.toBe(refusal);
    });
  });

  describe("startBuild", () => {
    it("creates a one-hour build lease on audited providers in the owner's project and returns its dseq", async () => {
      const app = createApp({ name: "web-shop" });
      const run = {
        buildId: faker.string.uuid(),
        builderImage: "heroku/builder:24",
        script: "echo build",
        env: { CONSOLE_REPOSITORY: "acme/web-shop", NOTE: LONG_ENV_VALUE }
      };
      const auditors = ["akash1auditor0000000000000000000000000000aa", "akash1auditor0000000000000000000000000000bb"];
      const { service, deploymentWriterService, user } = setup({
        auditors,
        config: { GIT_DEPLOYMENTS_BUILD_CPU: 3, GIT_DEPLOYMENTS_BUILD_MEMORY: "6Gi", GIT_DEPLOYMENTS_BUILD_STORAGE: "40Gi" }
      });
      deploymentWriterService.createInBackground.mockResolvedValue(acceptedCreate("7654321"));

      const buildRef = await service.startBuild(app, run);

      expect(buildRef).toBe("7654321");
      expect(deploymentWriterService.createInBackground).toHaveBeenCalledWith({
        sdl: dump(
          buildLeaseSdl({ image: "heroku/builder:24", script: "echo build", env: run.env, resources: { cpu: 3, memory: "6Gi", storage: "40Gi" }, auditors }),
          { lineWidth: -1 }
        ),
        name: "Build of web-shop",
        projectId: app.projectId,
        runtimeLimitHours: 1,
        userId: user.id,
        autoLease: true
      });
    });

    it("puts the App's variables in the build lease under one runner variable, so none can set a runner variable of its own", async () => {
      const app = createApp({ env: { NEXT_PUBLIC_API_URL: "https://api.example.com", PATH: "/nowhere", CONSOLE_IMAGE: "attacker.example.com/image" } });
      const env = buildRunnerEnv({
        repository: "acme/web-shop",
        cloneUrl: "https://github.com/acme/web-shop.git",
        commitSha: faker.git.commitSha(),
        image: "registry.example.com/apps/app-1:build-1",
        reportUrl: "https://console-api.example.com/v1/app-builds/build-1",
        reportToken: "report-token",
        timeoutSeconds: 1800,
        maxSourceKb: 1024,
        appEnv: app.env,
        keepAlive: true
      });
      const { service, deploymentWriterService } = setup();
      deploymentWriterService.createInBackground.mockResolvedValue(acceptedCreate("7654321"));

      await service.startBuild(app, { buildId: faker.string.uuid(), builderImage: "heroku/builder:24", script: BUILD_RUNNER_SCRIPT, env });

      const sdl = load(deploymentWriterService.createInBackground.mock.calls[0][0].sdl) as { services: Record<string, { env: string[] }> };
      const envLines = Object.values(sdl.services).flatMap(service => service.env);
      expect(envLines).toContain(
        `CONSOLE_APP_ENV=NEXT_PUBLIC_API_URL:${base64Of("https://api.example.com")} PATH:${base64Of("/nowhere")} CONSOLE_IMAGE:${base64Of("attacker.example.com/image")}`
      );
      expect(envLines).toContain("CONSOLE_IMAGE=registry.example.com/apps/app-1:build-1");
      expect(envLines.filter(line => !line.startsWith("CONSOLE_"))).toEqual([]);
    });

    it("runs as the owner of the app, with their organization and their rights", async () => {
      const app = createApp();
      const { service, deploymentWriterService, userRepository, organizationContextResolver, abilityService, executionContextService, user, context, ability } =
        setup();
      deploymentWriterService.createInBackground.mockResolvedValue(acceptedCreate("7654321"));

      await service.startBuild(app, { buildId: faker.string.uuid(), builderImage: "heroku/builder:24", script: "echo build", env: {} });

      expect(userRepository.findById).toHaveBeenCalledWith(app.userId);
      expect(organizationContextResolver.resolveBoundTo).toHaveBeenCalledWith(user, app.organizationId);
      expect(executionContextService.runWithContext).toHaveBeenCalledTimes(1);
      expect(executionContextService.set).toHaveBeenCalledWith("CURRENT_USER", user);
      expect(executionContextService.set).toHaveBeenCalledWith("ORGANIZATION_CONTEXT", context);
      expect(abilityService.getAbilityFor).toHaveBeenCalledWith("REGULAR_USER", user);
      expect(executionContextService.set).toHaveBeenCalledWith("ABILITY", ability);
    });

    it("files the build lease in no project when the app has none", async () => {
      const app = createApp({ projectId: null });
      const { service, deploymentWriterService } = setup();
      deploymentWriterService.createInBackground.mockResolvedValue(acceptedCreate("7654321"));

      await service.startBuild(app, { buildId: faker.string.uuid(), builderImage: "heroku/builder:24", script: "echo build", env: {} });

      expect(deploymentWriterService.createInBackground).toHaveBeenCalledWith(expect.objectContaining({ projectId: undefined }));
    });

    it("refuses to start a build for an app whose owner no longer exists", async () => {
      const app = createApp();
      const { service, deploymentWriterService } = setup({ user: null });

      await expect(service.startBuild(app, { buildId: faker.string.uuid(), builderImage: "heroku/builder:24", script: "echo build", env: {} })).rejects.toThrow(
        `User ${app.userId}, the owner of this App, no longer exists`
      );
      expect(deploymentWriterService.createInBackground).not.toHaveBeenCalled();
    });
  });

  describe("stopBuild", () => {
    it("closes the build lease as the owner of the app", async () => {
      const app = createApp();
      const { service, deploymentWriterService, user } = setup();

      await service.stopBuild(app, "7654321");

      expect(deploymentWriterService.closeInBackgroundByUserIdAndDseq).toHaveBeenCalledWith(user.id, "7654321");
    });

    it("skips a build lease that is not on chain", async () => {
      const app = createApp();
      const { service, deploymentWriterService, logger, createLogger } = setup();
      deploymentWriterService.closeInBackgroundByUserIdAndDseq.mockRejectedValue(createError(404, "Deployment not found"));

      await service.stopBuild(app, "7654321");

      expect(createLogger).toHaveBeenCalledWith({ context: "AkashAppRuntimeService" });
      expect(logger.warn).toHaveBeenCalledWith({
        event: "APP_DEPLOYMENT_CLOSE_SKIPPED",
        appId: app.id,
        dseq: "7654321",
        reason: "The deployment is not on chain"
      });
    });

    it("refuses to skip a build lease whose create is still queued, since it would appear after the close", async () => {
      const app = createApp();
      const { service, deploymentWriterService, jobQueueService, walletReaderService, wallet, user, logger } = setup();
      deploymentWriterService.closeInBackgroundByUserIdAndDseq.mockRejectedValue(createError(404, "Deployment not found"));
      jobQueueService.findPendingJobData.mockResolvedValue(mock<JobPayload<CreateDeployment>>());

      await expect(service.stopBuild(app, "7654321")).rejects.toMatchObject({
        status: 409,
        message: "This deployment is still being created. Try again in a minute."
      });
      expect(walletReaderService.getWalletByUserId).toHaveBeenCalledWith(user.id);
      expect(jobQueueService.findPendingJobData).toHaveBeenCalledWith(CreateDeployment, `createDeployment.${wallet.id}.7654321`);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("fails when the build lease cannot be closed for another reason", async () => {
      const { service, deploymentWriterService } = setup();
      deploymentWriterService.closeInBackgroundByUserIdAndDseq.mockRejectedValue(createError(503, "Chain unavailable"));

      await expect(service.stopBuild(createApp(), "7654321")).rejects.toMatchObject({ status: 503 });
    });

    it("fails when closing the build lease throws something other than an HTTP error", async () => {
      const { service, deploymentWriterService } = setup();
      deploymentWriterService.closeInBackgroundByUserIdAndDseq.mockRejectedValue(new Error("signer crashed"));

      await expect(service.stopBuild(createApp(), "7654321")).rejects.toThrow("signer crashed");
    });
  });

  describe("getBuildState", () => {
    it("reads the build lease off the chain with the wallet of the app's owner", async () => {
      const { service, deploymentReaderService, walletReaderService, wallet, user } = setup();
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockResolvedValue(
        createGetDeploymentResponseData({ state: "active", leases: [createDeploymentLease({ state: "active" })] })
      );

      const state = await service.getBuildState(createApp({ userId: user.id }), "3333333");

      expect(state).toBe("alive");
      expect(walletReaderService.getWalletByUserId).toHaveBeenCalledWith(user.id);
      expect(deploymentReaderService.findByWalletAndDseqWithoutProviderStatus).toHaveBeenCalledWith(wallet, "3333333");
      expect(deploymentReaderService.findByUserIdAndDseq).not.toHaveBeenCalled();
    });

    it("reports a build lease still waiting for its lease as alive", async () => {
      const { service, deploymentReaderService } = setup();
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockResolvedValue(createGetDeploymentResponseData({ state: "active", leases: [] }));

      expect(await service.getBuildState(createApp(), "3333333")).toBe("alive");
    });

    it("reports a build lease that is not on chain yet as alive", async () => {
      const { service, deploymentReaderService } = setup();
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockRejectedValue(createError(404, "Deployment not found"));

      expect(await service.getBuildState(createApp(), "3333333")).toBe("alive");
    });

    it("reports a closed build lease as gone", async () => {
      const { service, deploymentReaderService } = setup();
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockResolvedValue(
        createGetDeploymentResponseData({ state: "closed", leases: [createDeploymentLease({ state: "active" })] })
      );

      expect(await service.getBuildState(createApp(), "3333333")).toBe("gone");
    });

    it("reports a build lease whose provider closed every lease as gone", async () => {
      const { service, deploymentReaderService } = setup();
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockResolvedValue(
        createGetDeploymentResponseData({
          state: "active",
          leases: [createDeploymentLease({ state: "closed" }), createDeploymentLease({ state: "insufficient_funds" })]
        })
      );

      expect(await service.getBuildState(createApp(), "3333333")).toBe("gone");
    });

    it("reports a build lease with one lease still active as alive", async () => {
      const { service, deploymentReaderService } = setup();
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockResolvedValue(
        createGetDeploymentResponseData({ state: "active", leases: [createDeploymentLease({ state: "closed" }), createDeploymentLease({ state: "active" })] })
      );

      expect(await service.getBuildState(createApp(), "3333333")).toBe("alive");
    });

    it("fails when the build lease cannot be read", async () => {
      const { service, deploymentReaderService } = setup();
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockRejectedValue(new Error("chain node timeout"));

      await expect(service.getBuildState(createApp(), "3333333")).rejects.toThrow("chain node timeout");
    });
  });

  describe("deploy", () => {
    it("creates the production deployment of an app that has none and returns its dseq", async () => {
      const app = createApp({
        name: "web-shop",
        productionDeploymentRef: null,
        port: 3000,
        cpu: 1,
        memory: "1Gi",
        storage: "2Gi",
        env: { NOTE: LONG_ENV_VALUE }
      });
      const image = `registry.example.com/apps/${app.id}@sha256:abc`;
      const credentials = { host: "registry.example.com", username: "console-builder", password: faker.internet.password() };
      const { service, deploymentWriterService, deploymentReaderService, user } = setup();
      deploymentWriterService.createInBackground.mockResolvedValue(acceptedCreate("1111111"));

      const deploymentRef = await service.deploy(app, { image, credentials });

      expect(deploymentRef).toBe("1111111");
      expect(deploymentReaderService.findByUserIdAndDseq).not.toHaveBeenCalled();
      expect(deploymentWriterService.createInBackground).toHaveBeenCalledWith({
        sdl: dump(appDeploymentSdl({ image, credentials, env: { NOTE: LONG_ENV_VALUE }, port: 3000, resources: { cpu: 1, memory: "1Gi", storage: "2Gi" } }), {
          lineWidth: -1
        }),
        name: "web-shop",
        projectId: app.projectId,
        userId: user.id,
        autoLease: true
      });
    });

    it("files a new production deployment in no project when the app has none", async () => {
      const { service, deploymentWriterService } = setup();
      deploymentWriterService.createInBackground.mockResolvedValue(acceptedCreate("1111111"));

      await service.deploy(createApp({ projectId: null, productionDeploymentRef: null }), { image: "registry.example.com/apps/x@sha256:abc" });

      expect(deploymentWriterService.createInBackground).toHaveBeenCalledWith(expect.objectContaining({ projectId: undefined }));
    });

    it("moves a production deployment a provider holds to the new image in place", async () => {
      const app = createApp({ productionDeploymentRef: "2222222" });
      const image = `registry.example.com/apps/${app.id}@sha256:def`;
      const { service, deploymentWriterService, deploymentReaderService, user, ability } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockResolvedValue(
        createGetDeploymentResponseData({
          dseq: "2222222",
          state: "active",
          leases: [createDeploymentLease({ dseq: "2222222", state: "closed" }), createDeploymentLease({ dseq: "2222222" })]
        })
      );

      const deploymentRef = await service.deploy(app, { image });

      expect(deploymentRef).toBe("2222222");
      expect(deploymentReaderService.findByUserIdAndDseq).toHaveBeenCalledWith(user.id, "2222222");
      expect(deploymentWriterService.patchByUserIdAndDseq).toHaveBeenCalledWith(user.id, "2222222", { services: { app: { image } } }, ability);
      expect(deploymentWriterService.createInBackground).not.toHaveBeenCalled();
      expect(deploymentWriterService.closeInBackgroundByUserIdAndDseq).not.toHaveBeenCalled();
    });

    it("writes the release's pull credential into a production deployment it moves in place", async () => {
      const app = createApp({ productionDeploymentRef: "2222222" });
      const image = `registry.example.com/apps/${app.id}@sha256:def`;
      const credentials = { host: "registry.example.com", username: "pull_4f1c", password: "s3cret" };
      const { service, deploymentWriterService, deploymentReaderService, user, ability } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockResolvedValue(
        createGetDeploymentResponseData({ dseq: "2222222", state: "active", leases: [createDeploymentLease({ dseq: "2222222" })] })
      );

      await service.deploy(app, { image, credentials });

      expect(deploymentWriterService.patchByUserIdAndDseq).toHaveBeenCalledWith(user.id, "2222222", { services: { app: { image, credentials } } }, ability);
    });

    it.each([
      { case: "no provider ever leased", leases: [] },
      { case: "its provider stopped holding", leases: [createDeploymentLease({ dseq: "2222222", state: "closed" })] }
    ])("closes an active production deployment $case and creates a new one", async ({ leases }) => {
      const app = createApp({ productionDeploymentRef: "2222222" });
      const { service, deploymentWriterService, deploymentReaderService, user } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockResolvedValue(createGetDeploymentResponseData({ dseq: "2222222", state: "active", leases }));
      deploymentWriterService.createInBackground.mockResolvedValue(acceptedCreate("3333333"));

      const deploymentRef = await service.deploy(app, { image: "registry.example.com/apps/x@sha256:abc" });

      expect(deploymentRef).toBe("3333333");
      expect(deploymentWriterService.closeInBackgroundByUserIdAndDseq).toHaveBeenCalledExactlyOnceWith(user.id, "2222222");
      expect(deploymentWriterService.patchByUserIdAndDseq).not.toHaveBeenCalled();
    });

    it("creates a new production deployment when the previous one was closed", async () => {
      const app = createApp({ productionDeploymentRef: "2222222" });
      const { service, deploymentWriterService, deploymentReaderService } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockResolvedValue(createGetDeploymentResponseData({ dseq: "2222222", state: "closed" }));
      deploymentWriterService.createInBackground.mockResolvedValue(acceptedCreate("3333333"));

      const deploymentRef = await service.deploy(app, { image: "registry.example.com/apps/x@sha256:abc" });

      expect(deploymentRef).toBe("3333333");
      expect(deploymentWriterService.patchByUserIdAndDseq).not.toHaveBeenCalled();
      expect(deploymentWriterService.closeInBackgroundByUserIdAndDseq).not.toHaveBeenCalled();
    });

    it("creates a new production deployment when the previous one is not on chain", async () => {
      const app = createApp({ productionDeploymentRef: "2222222" });
      const { service, deploymentWriterService, deploymentReaderService } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockRejectedValue(createError(404, "Deployment not found"));
      deploymentWriterService.createInBackground.mockResolvedValue(acceptedCreate("3333333"));

      const deploymentRef = await service.deploy(app, { image: "registry.example.com/apps/x@sha256:abc" });

      expect(deploymentRef).toBe("3333333");
      expect(deploymentWriterService.patchByUserIdAndDseq).not.toHaveBeenCalled();
    });

    it("waits for a previous production deployment whose create is still queued instead of creating another", async () => {
      const app = createApp({ productionDeploymentRef: "2222222" });
      const { service, deploymentWriterService, deploymentReaderService, jobQueueService, wallet } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockRejectedValue(createError(404, "Deployment not found"));
      jobQueueService.findPendingJobData.mockResolvedValue(mock<JobPayload<CreateDeployment>>());

      await expect(service.deploy(app, { image: "registry.example.com/apps/x@sha256:abc" })).rejects.toBeInstanceOf(AppRuntimeBusyError);
      expect(jobQueueService.findPendingJobData).toHaveBeenCalledWith(CreateDeployment, `createDeployment.${wallet.id}.2222222`);
      expect(deploymentWriterService.createInBackground).not.toHaveBeenCalled();
    });

    it("fails without creating anything when the previous production deployment cannot be read", async () => {
      const app = createApp({ productionDeploymentRef: "2222222" });
      const { service, deploymentWriterService, deploymentReaderService } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockRejectedValue(createError(503, "Chain unavailable"));

      await expect(service.deploy(app, { image: "registry.example.com/apps/x@sha256:abc" })).rejects.toMatchObject({ status: 503 });
      expect(deploymentWriterService.createInBackground).not.toHaveBeenCalled();
      expect(deploymentWriterService.patchByUserIdAndDseq).not.toHaveBeenCalled();
    });
  });

  describe("assertCanDeploy", () => {
    it("checks that the owner can fund the production deployment deploy would create, in the app's project", async () => {
      const app = createApp({ productionDeploymentRef: null, port: 3000, cpu: 1, memory: "1Gi", storage: "2Gi", env: { NOTE: "on" } });
      const image = `registry.example.com/apps/${app.id}@sha256:abc`;
      const { service, deploymentWriterService, deploymentReaderService, user } = setup();

      await service.assertCanDeploy(app, { image });

      expect(deploymentReaderService.findByUserIdAndDseq).not.toHaveBeenCalled();
      expect(deploymentWriterService.assertCanFundCreate).toHaveBeenCalledWith({
        sdl: dump(appDeploymentSdl({ image, env: { NOTE: "on" }, port: 3000, resources: { cpu: 1, memory: "1Gi", storage: "2Gi" } }), { lineWidth: -1 }),
        projectId: app.projectId,
        userId: user.id
      });
      expect(deploymentWriterService.createInBackground).not.toHaveBeenCalled();
    });

    it("checks in no project when the app has none", async () => {
      const { service, deploymentWriterService } = setup();

      await service.assertCanDeploy(createApp({ projectId: null, productionDeploymentRef: null }), { image: "registry.example.com/apps/x@sha256:abc" });

      expect(deploymentWriterService.assertCanFundCreate).toHaveBeenCalledWith(expect.objectContaining({ projectId: undefined }));
    });

    it("checks nothing for a release moved in place onto a production deployment a provider holds", async () => {
      const app = createApp({ productionDeploymentRef: "2222222" });
      const { service, deploymentWriterService, deploymentReaderService, user } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockResolvedValue(
        createGetDeploymentResponseData({ dseq: "2222222", state: "active", leases: [createDeploymentLease({ dseq: "2222222" })] })
      );

      await service.assertCanDeploy(app, { image: "registry.example.com/apps/x@sha256:abc" });

      expect(deploymentReaderService.findByUserIdAndDseq).toHaveBeenCalledWith(user.id, "2222222");
      expect(deploymentWriterService.assertCanFundCreate).not.toHaveBeenCalled();
    });

    it.each([
      { case: "no provider holds", read: () => Promise.resolve(createGetDeploymentResponseData({ dseq: "2222222", state: "active", leases: [] })) },
      { case: "was closed", read: () => Promise.resolve(createGetDeploymentResponseData({ dseq: "2222222", state: "closed" })) },
      { case: "is not on chain", read: () => Promise.reject(createError(404, "Deployment not found")) }
    ])("checks the new production deployment that replaces one that $case", async ({ read }) => {
      const { service, deploymentWriterService, deploymentReaderService } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockImplementation(read);

      await service.assertCanDeploy(createApp({ productionDeploymentRef: "2222222" }), { image: "registry.example.com/apps/x@sha256:abc" });

      expect(deploymentWriterService.assertCanFundCreate).toHaveBeenCalledTimes(1);
    });

    it("checks nothing while the production deployment's create is still queued, since deploy waits for it", async () => {
      const app = createApp({ productionDeploymentRef: "2222222" });
      const { service, deploymentWriterService, deploymentReaderService, jobQueueService, wallet } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockRejectedValue(createError(404, "Deployment not found"));
      jobQueueService.findPendingJobData.mockResolvedValue(mock<JobPayload<CreateDeployment>>());

      await service.assertCanDeploy(app, { image: "registry.example.com/apps/x@sha256:abc" });

      expect(jobQueueService.findPendingJobData).toHaveBeenCalledWith(CreateDeployment, `createDeployment.${wallet.id}.2222222`);
      expect(deploymentWriterService.assertCanFundCreate).not.toHaveBeenCalled();
    });

    it("checks without looking for a queued create when the app has no production deployment", async () => {
      const { service, deploymentWriterService, jobQueueService } = setup();

      await service.assertCanDeploy(createApp({ productionDeploymentRef: null }), { image: "registry.example.com/apps/x@sha256:abc" });

      expect(jobQueueService.findPendingJobData).not.toHaveBeenCalled();
      expect(deploymentWriterService.assertCanFundCreate).toHaveBeenCalledTimes(1);
    });

    it("passes on the refusal of a release the owner cannot fund", async () => {
      const { service, deploymentWriterService } = setup();
      const refusal = createError(402, "Not enough balance to cover the deployment deposit.", { errorCode: "insufficient_balance" });
      deploymentWriterService.assertCanFundCreate.mockRejectedValue(refusal);

      await expect(service.assertCanDeploy(createApp({ productionDeploymentRef: null }), { image: "registry.example.com/apps/x@sha256:abc" })).rejects.toBe(
        refusal
      );
    });
  });

  describe("updatePullCredentials", () => {
    const credentials = { host: "registry.example.com", username: "pull_4f1c", password: "s3cret" };

    it("writes only the credential into the production deployment a provider holds", async () => {
      const app = createApp({ productionDeploymentRef: "2222222" });
      const { service, deploymentWriterService, deploymentReaderService, user, ability } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockResolvedValue(
        createGetDeploymentResponseData({ dseq: "2222222", state: "active", leases: [createDeploymentLease({ dseq: "2222222" })] })
      );

      expect(await service.updatePullCredentials(app, credentials)).toBe(true);
      expect(deploymentWriterService.patchByUserIdAndDseq).toHaveBeenCalledWith(user.id, "2222222", { services: { app: { credentials } } }, ability);
    });

    it("writes nothing for an App that was never deployed", async () => {
      const { service, deploymentWriterService, deploymentReaderService } = setup();

      expect(await service.updatePullCredentials(createApp({ productionDeploymentRef: null }), credentials)).toBe(false);
      expect(deploymentReaderService.findByUserIdAndDseq).not.toHaveBeenCalled();
      expect(deploymentWriterService.patchByUserIdAndDseq).not.toHaveBeenCalled();
    });

    it("writes nothing into a deployment no provider holds", async () => {
      const app = createApp({ productionDeploymentRef: "2222222" });
      const { service, deploymentWriterService, deploymentReaderService } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockResolvedValue(createGetDeploymentResponseData({ dseq: "2222222", state: "active", leases: [] }));

      expect(await service.updatePullCredentials(app, credentials)).toBe(false);
      expect(deploymentWriterService.patchByUserIdAndDseq).not.toHaveBeenCalled();
    });

    it("writes nothing into a deployment that is not on chain", async () => {
      const app = createApp({ productionDeploymentRef: "2222222" });
      const { service, deploymentWriterService, deploymentReaderService } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockRejectedValue(createError(404, "Deployment not found"));

      expect(await service.updatePullCredentials(app, credentials)).toBe(false);
      expect(deploymentWriterService.patchByUserIdAndDseq).not.toHaveBeenCalled();
    });
  });

  describe("getStatus", () => {
    it("reports an app without a production deployment as gone", async () => {
      const { service, userRepository } = setup();

      const status = await service.getStatus(createApp({ productionDeploymentRef: null }));

      expect(status).toEqual({ state: "gone" });
      expect(userRepository.findById).not.toHaveBeenCalled();
    });

    it("reports a deployment that is not on chain yet as pending", async () => {
      const { service, deploymentReaderService, user } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockRejectedValue(createError(404, "Deployment not found"));

      const status = await service.getStatus(createApp({ productionDeploymentRef: "2222222" }));

      expect(status).toEqual({ state: "pending" });
      expect(deploymentReaderService.findByUserIdAndDseq).toHaveBeenCalledWith(user.id, "2222222");
    });

    it("fails when the deployment cannot be read", async () => {
      const { service, deploymentReaderService } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockRejectedValue(new Error("chain node timeout"));

      await expect(service.getStatus(createApp({ productionDeploymentRef: "2222222" }))).rejects.toThrow("chain node timeout");
    });

    it("reports a closed deployment as gone", async () => {
      const { service, deploymentReaderService } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockResolvedValue(createGetDeploymentResponseData({ state: "closed" }));

      const status = await service.getStatus(createApp({ productionDeploymentRef: "2222222" }));

      expect(status).toEqual({ state: "gone" });
    });

    it("reports a deployment whose replicas are all ready and updated as ready at its address", async () => {
      const { service, deploymentReaderService } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockResolvedValue(
        runningDeployment({ total: 2, ready_replicas: 2, updated_replicas: 2, uris: ["web-shop.provider.example.com", "other.provider.example.com"] })
      );

      const status = await service.getStatus(createApp({ productionDeploymentRef: "2222222" }));

      expect(status).toEqual({ state: "ready", url: "http://web-shop.provider.example.com" });
    });

    it("reports a deployment without a lease as pending", async () => {
      const { service, deploymentReaderService } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockResolvedValue(createGetDeploymentResponseData({ state: "active", leases: [] }));

      const status = await service.getStatus(createApp({ productionDeploymentRef: "2222222" }));

      expect(status).toEqual({ state: "pending" });
    });

    it("reports a lease the provider reports nothing for as pending", async () => {
      const { service, deploymentReaderService } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockResolvedValue(
        createGetDeploymentResponseData({ state: "active", leases: [createDeploymentLease({ status: null })] })
      );

      const status = await service.getStatus(createApp({ productionDeploymentRef: "2222222" }));

      expect(status).toEqual({ state: "pending" });
    });

    it("reports a lease that runs no app service as pending", async () => {
      const { service, deploymentReaderService } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockResolvedValue(runningDeployment({ total: 1, ready_replicas: 1, updated_replicas: 1 }, "web"));

      const status = await service.getStatus(createApp({ productionDeploymentRef: "2222222" }));

      expect(status).toEqual({ state: "pending" });
    });

    it("reports a service without replicas as pending", async () => {
      const { service, deploymentReaderService } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockResolvedValue(runningDeployment({ total: 0, ready_replicas: 0, updated_replicas: 0 }));

      const status = await service.getStatus(createApp({ productionDeploymentRef: "2222222" }));

      expect(status).toEqual({ state: "pending" });
    });

    it("reports a service with replicas that are not ready yet as pending", async () => {
      const { service, deploymentReaderService } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockResolvedValue(runningDeployment({ total: 2, ready_replicas: 1, updated_replicas: 2 }));

      const status = await service.getStatus(createApp({ productionDeploymentRef: "2222222" }));

      expect(status).toEqual({ state: "pending" });
    });

    it("reports a service with replicas still running the previous image as pending", async () => {
      const { service, deploymentReaderService } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockResolvedValue(runningDeployment({ total: 2, ready_replicas: 2, updated_replicas: 1 }));

      const status = await service.getStatus(createApp({ productionDeploymentRef: "2222222" }));

      expect(status).toEqual({ state: "pending" });
    });

    it("reports a rolled-out service without an address as pending", async () => {
      const { service, deploymentReaderService } = setup();
      deploymentReaderService.findByUserIdAndDseq.mockResolvedValue(runningDeployment({ total: 1, ready_replicas: 1, updated_replicas: 1, uris: [] }));

      const status = await service.getStatus(createApp({ productionDeploymentRef: "2222222" }));

      expect(status).toEqual({ state: "pending" });
    });
  });

  describe("isDeploymentOpen", () => {
    it("reads the deployment from the chain index under the address of the App owner's wallet", async () => {
      const { service, deploymentRepository, walletReaderService, executionContextService, user, wallet } = setup();
      deploymentRepository.findByOwnerAndDseq.mockResolvedValue(mock<Deployment>({ closedHeight: undefined }));
      const app = createApp({ userId: user.id });

      const isOpen = await service.isDeploymentOpen(app, "2222222");

      expect(isOpen).toBe(true);
      expect(walletReaderService.getWalletByUserId).toHaveBeenCalledWith(user.id);
      expect(deploymentRepository.findByOwnerAndDseq).toHaveBeenCalledWith(wallet.address, "2222222");
      expect(executionContextService.set).toHaveBeenCalledWith("CURRENT_USER", user);
    });

    it("reports a deployment closed on chain as closed", async () => {
      const { service, deploymentRepository } = setup();
      deploymentRepository.findByOwnerAndDseq.mockResolvedValue(mock<Deployment>({ closedHeight: 5_000_000 }));

      await expect(service.isDeploymentOpen(createApp(), "2222222")).resolves.toBe(false);
    });

    it("reports a deployment not indexed yet as open", async () => {
      const { service, deploymentRepository } = setup();
      deploymentRepository.findByOwnerAndDseq.mockResolvedValue(null);

      await expect(service.isDeploymentOpen(createApp(), "2222222")).resolves.toBe(true);
    });
  });

  describe("remove", () => {
    it("closes the production deployment as the owner of the app", async () => {
      const { service, deploymentWriterService, user } = setup();

      await service.remove(createApp({ productionDeploymentRef: "2222222" }));

      expect(deploymentWriterService.closeInBackgroundByUserIdAndDseq).toHaveBeenCalledWith(user.id, "2222222");
    });

    it("closes nothing for an app that was never deployed", async () => {
      const { service, deploymentWriterService, userRepository } = setup();

      await service.remove(createApp({ productionDeploymentRef: null }));

      expect(userRepository.findById).not.toHaveBeenCalled();
      expect(deploymentWriterService.closeInBackgroundByUserIdAndDseq).not.toHaveBeenCalled();
    });

    it("forgets a production deployment that is not on chain", async () => {
      const { service, deploymentWriterService } = setup();
      deploymentWriterService.closeInBackgroundByUserIdAndDseq.mockRejectedValue(createError(404, "Deployment not found"));

      await expect(service.remove(createApp({ productionDeploymentRef: "2222222" }))).resolves.toBeUndefined();
    });
  });

  function setup(input: { user?: UserOutput | null; auditors?: string[]; config?: Partial<GitDeploymentConfig> } = {}) {
    const user = input.user === null ? undefined : (input.user ?? createUser());
    const context = createOrganizationContext();
    const ability = createMongoAbility([{ action: "manage", subject: "all" }]);
    const deploymentWriterService = mock<DeploymentWriterService>();
    const deploymentReaderService = mock<DeploymentReaderService>();
    const deploymentRepository = mock<DeploymentRepository>();
    const auditorService = mock<AuditorService>();
    auditorService.getAuditors.mockResolvedValue(
      (input.auditors ?? ["akash1365yvmc4s7awdyj3n2sav7xfx76adc6dnmlx63"]).map(address => ({
        id: faker.string.uuid(),
        name: faker.company.name(),
        address,
        website: faker.internet.url()
      }))
    );
    const userRepository = mock<UserRepository>();
    userRepository.findById.mockResolvedValue(user);
    const organizationContextResolver = mock<OrganizationContextResolver>();
    organizationContextResolver.resolveBoundTo.mockResolvedValue(context);
    const abilityService = mock<AbilityService>();
    abilityService.getAbilityFor.mockReturnValue(ability);
    const executionContextService = mock<ExecutionContextService>({ runWithContext: vi.fn(callback => callback()) });
    const wallet = mock<WalletInitialized>({ id: faker.number.int({ min: 1, max: 100_000 }), address: `akash1${faker.string.alphanumeric(38)}` });
    const walletReaderService = mock<WalletReaderService>();
    walletReaderService.getWalletByUserId.mockResolvedValue(wallet);
    const jobQueueService = mock<JobQueueService>();
    jobQueueService.findPendingJobData.mockResolvedValue(undefined);
    const config: GitDeploymentConfig = { ...envSchema.parse({}), ...input.config };
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);

    const service = new AkashAppRuntimeService(
      deploymentWriterService,
      deploymentReaderService,
      deploymentRepository,
      auditorService,
      userRepository,
      organizationContextResolver,
      abilityService,
      executionContextService,
      walletReaderService,
      jobQueueService,
      config,
      createLogger
    );

    return {
      service,
      user: user!,
      context,
      ability,
      deploymentWriterService,
      deploymentReaderService,
      deploymentRepository,
      userRepository,
      organizationContextResolver,
      abilityService,
      executionContextService,
      walletReaderService,
      wallet,
      jobQueueService,
      config,
      logger,
      createLogger
    };
  }
});

function acceptedCreate(dseq: string) {
  return { dseq, manifest: faker.string.alphanumeric(64), activityId: faker.string.uuid(), autoLease: true };
}

function runningDeployment(
  service: { total: number; ready_replicas: number; updated_replicas: number; uris?: string[] },
  serviceName = "app"
): GetDeploymentResponse["data"] {
  const status = createLeaseStatus(serviceName);
  status.services[serviceName] = { ...status.services[serviceName], ...service };

  return createGetDeploymentResponseData({ state: "active", leases: [createDeploymentLease({ status })] });
}

function base64Of(value: string): string {
  return Buffer.from(value).toString("base64");
}
