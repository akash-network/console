import "@src/app/providers/jobs.provider";

import { faker } from "@faker-js/faker";
import { afterEach, describe, expect, it, vi } from "bun:test";
import nock from "nock";
import { container } from "tsyringe";

import { ManagedSignerService } from "@src/billing/services/managed-signer/managed-signer.service";
import { DenomExchangeService } from "@src/chain/services/denom-exchange/denom-exchange.service";
import { JOB_NAME } from "@src/core";
import type { DeploymentResponse } from "@src/deployment/http-schemas/deployment.schema";
import { DeploymentSettingRepository } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import { CreateDeploymentHandler } from "@src/deployment/services/create-deployment/create-deployment.handler";
import { CreateDeployment, createDeploymentKeyFor } from "@src/deployment/services/create-deployment/create-deployment.job";
import { DeleteUnbackedDeploymentSettingHandler } from "@src/deployment/services/delete-unbacked-deployment-setting/delete-unbacked-deployment-setting.handler";
import { DeploymentReaderService } from "@src/deployment/services/deployment-reader/deployment-reader.service";
import { ReconcileDeploymentCreateHandler } from "@src/deployment/services/reconcile-deployment-create/reconcile-deployment-create.handler";
import { RecordDeploymentSettingHandler } from "@src/deployment/services/record-deployment-setting/record-deployment-setting.handler";
import { MAX_APP_ENV_BYTES } from "@src/git-deployment/http-schemas/app.schema";
import { BUILD_RUNNER_SCRIPT, buildRunnerEnv } from "@src/git-deployment/lib/build-runner/build-runner";
import { ProjectRepository } from "@src/organization/repositories/project/project.repository";
import { ProviderService } from "@src/provider/services/provider/provider.service";
import { AkashAppRuntimeService } from "./akash-app-runtime.service";

import { registerFakeSdlSecretsKms, warmSealingKeyAsBootWould } from "@test/mocks/sdl-secrets-kms.mock";
import { seedApp } from "@test/seeders/db/git-deployment.seeder";
import { seedPersonalOrganizationIdOf, seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { findJobRows, useJobWorkers } from "@test/services/job-queue-harness";

const REGISTRY_HOST = "registry.git-deployments.test";
const LEASE_PROVIDER = "akash1provider";
const REGISTRY_CREDENTIALS = { host: REGISTRY_HOST, username: "console", password: faker.string.alphanumeric(32) };

registerFakeSdlSecretsKms();

const jobWorkers = useJobWorkers(() => [
  container.resolve(CreateDeploymentHandler),
  container.resolve(ReconcileDeploymentCreateHandler),
  container.resolve(DeleteUnbackedDeploymentSettingHandler),
  container.resolve(RecordDeploymentSettingHandler)
]);

describe(AkashAppRuntimeService.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
    nock.cleanAll();
  });

  describe("startBuild", () => {
    it("has Console accept the lease of a real build and queue it to be leased without the owner", async () => {
      const { runtime, app, user, wallet, findSetting } = await setup();
      const buildId = faker.string.uuid();
      const gitToken = `ghs_${faker.string.alphanumeric(36)}`;
      const reportToken = faker.string.alphanumeric(43);
      const npmToken = `npm_${faker.string.alphanumeric(36)}`;

      const dseq = await runtime.startBuild(app, {
        buildId,
        builderImage: "heroku/builder:24",
        script: BUILD_RUNNER_SCRIPT,
        env: buildRunnerEnvOf(app, buildId, { gitToken, reportToken, appEnv: { ...app.env, NPM_TOKEN: npmToken } })
      });

      const setting = await findSetting(dseq);
      expect(setting).toEqual(expect.objectContaining({ userId: user.id, dseq, name: `Build of ${app.name}`, runtimeLimitHours: 1 }));
      expect(setting?.sdl).toContain("CONSOLE_GIT_TOKEN");
      expect(setting?.sdl).toContain("CONSOLE_APP_ENV");
      expect(setting?.sdl).not.toContain(npmToken);
      expect(setting?.sdl).not.toContain(Buffer.from(npmToken).toString("base64"));
      expect(setting?.sdl).not.toContain(gitToken);
      expect(setting?.sdl).not.toContain(reportToken);
      expect(setting?.sdl).not.toContain(Buffer.from(`${REGISTRY_CREDENTIALS.username}:${REGISTRY_CREDENTIALS.password}`).toString("base64"));
      expect(await findJobRows(CreateDeployment[JOB_NAME], { singletonKey: createDeploymentKeyFor({ walletId: wallet.id, dseq }) })).toEqual([
        expect.objectContaining({ data: expect.objectContaining({ userId: user.id, dseq, autoLease: true }) })
      ]);
    });
    it("has Console accept the lease of a build whose App variables fill the App's 64 KB limit", async () => {
      const { runtime, app, user, wallet, findSetting } = await setup();
      const buildId = faker.string.uuid();
      const appEnv = { FIRST_HALF: faker.string.alphanumeric(32_700), SECOND_HALF: faker.string.alphanumeric(32_700) };

      const dseq = await runtime.startBuild(app, {
        buildId,
        builderImage: "heroku/builder:24",
        script: BUILD_RUNNER_SCRIPT,
        env: buildRunnerEnvOf(app, buildId, { gitToken: faker.string.alphanumeric(40), reportToken: faker.string.alphanumeric(43), appEnv })
      });

      expect(Buffer.byteLength(JSON.stringify(appEnv))).toBeGreaterThan(MAX_APP_ENV_BYTES - 200);
      expect(Buffer.byteLength(JSON.stringify(appEnv))).toBeLessThanOrEqual(MAX_APP_ENV_BYTES);
      expect(await findSetting(dseq)).toEqual(expect.objectContaining({ userId: user.id, dseq, name: `Build of ${app.name}` }));
      expect(await findJobRows(CreateDeployment[JOB_NAME], { singletonKey: createDeploymentKeyFor({ walletId: wallet.id, dseq }) })).toEqual([
        expect.objectContaining({ data: expect.objectContaining({ userId: user.id, dseq, autoLease: true }) })
      ]);
    });
  });

  describe("deploy", () => {
    it("has Console accept a first deployment that pulls an image by digest with the registry credential", async () => {
      const { runtime, app, user, wallet, findSetting } = await setup();
      const image = createImageOf(app);

      const dseq = await runtime.deploy(app, { image, credentials: REGISTRY_CREDENTIALS });

      const setting = await findSetting(dseq);
      expect(setting).toEqual(expect.objectContaining({ userId: user.id, dseq, name: app.name, runtimeLimitHours: null }));
      expect(setting?.sdl).toContain(image);
      expect(setting?.sdl).not.toContain(REGISTRY_CREDENTIALS.password);
      expect(await findJobRows(CreateDeployment[JOB_NAME], { singletonKey: createDeploymentKeyFor({ walletId: wallet.id, dseq }) })).toEqual([
        expect.objectContaining({ data: expect.objectContaining({ userId: user.id, dseq, autoLease: true }) })
      ]);
    });

    it("moves a running deployment to the next image in place, still pulling with the registry credential", async () => {
      const { runtime, app, findSetting, answerChainWithActiveDeployment, pushManifest } = await setup();
      const firstDseq = await runtime.deploy(app, { image: createImageOf(app), credentials: REGISTRY_CREDENTIALS });
      answerChainWithActiveDeployment(firstDseq);
      const nextImage = createImageOf(app);

      const dseq = await runtime.deploy({ ...app, productionDeploymentRef: firstDseq }, { image: nextImage, credentials: REGISTRY_CREDENTIALS });

      expect(dseq).toBe(firstDseq);
      expect((await findSetting(firstDseq))?.sdl).toContain(nextImage);
      expect(pushManifest).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          provider: LEASE_PROVIDER,
          dseq: firstDseq,
          manifest: expect.stringMatching(new RegExp(`${nextImage}.*${REGISTRY_CREDENTIALS.password}|${REGISTRY_CREDENTIALS.password}.*${nextImage}`))
        })
      );
    });
  });

  function buildRunnerEnvOf(
    app: { id: string; repository: string },
    buildId: string,
    secrets: { gitToken: string; reportToken: string; appEnv: Record<string, string> }
  ) {
    return buildRunnerEnv({
      repository: app.repository,
      cloneUrl: `https://github.com/${app.repository}.git`,
      gitToken: secrets.gitToken,
      commitSha: faker.git.commitSha(),
      image: `${REGISTRY_HOST}/apps/${app.id}:${buildId}`,
      registryCredentials: REGISTRY_CREDENTIALS,
      reportUrl: `https://console-api.git-deployments.test/v1/app-builds/${buildId}`,
      reportToken: secrets.reportToken,
      timeoutSeconds: 1800,
      maxSourceKb: 1024 * 1024,
      appEnv: secrets.appEnv,
      keepAlive: true
    });
  }

  function createImageOf(app: { id: string }) {
    return `${REGISTRY_HOST}/apps/${app.id}@sha256:${faker.string.hexadecimal({ length: 64, casing: "lower", prefix: "" })}`;
  }

  function activeDeploymentOf(owner: string, dseq: string): DeploymentResponse {
    return {
      deployment: { id: { owner, dseq }, state: "active", hash: Buffer.from("the first version").toString("base64"), created_at: "1" },
      leases: [
        {
          id: { owner, dseq, gseq: 1, oseq: 1, provider: LEASE_PROVIDER, bseq: 1 },
          state: "active",
          price: { denom: "uakt", amount: "1000" },
          created_at: "1",
          closed_on: "",
          status: null
        }
      ],
      escrow_account: {
        id: { scope: "deployment", xid: dseq },
        state: { owner, state: "open", transferred: [], settled_at: "0", funds: [], deposits: [] }
      }
    };
  }

  async function setup() {
    await jobWorkers();
    await warmSealingKeyAsBootWould();
    vi.spyOn(container.resolve(DenomExchangeService), "getExchangeRateToUSD").mockResolvedValue({
      price: 2,
      volume: 0,
      marketCap: 0,
      marketCapRank: 0,
      priceChange24h: 0,
      priceChangePercentage24: 0
    });
    vi.spyOn(container.resolve(ManagedSignerService), "assertCanBroadcast").mockResolvedValue(undefined);
    vi.spyOn(container.resolve(ManagedSignerService), "executeDecodedTxByUserWallet").mockResolvedValue({
      code: 0,
      hash: "tx-hash",
      transactionHash: "tx-hash",
      rawLog: ""
    });
    vi.spyOn(container.resolve(ProviderService), "toProviderAuth").mockResolvedValue({ type: "jwt", token: "provider-token" });
    const pushManifest = vi.spyOn(container.resolve(ProviderService), "sendManifest").mockResolvedValue(true);
    const { user, wallet } = await seedUserWithWallet();
    const organizationId = await seedPersonalOrganizationIdOf(user.id);
    const project = await container.resolve(ProjectRepository).findDefaultByOrganizationId(organizationId);
    const app = await seedApp({ organizationId, userId: user.id, projectId: project?.id, env: { NODE_ENV: "production", GREETING: "hello from a build" } });
    const deploymentSettingRepository = container.resolve(DeploymentSettingRepository);

    return {
      runtime: container.resolve(AkashAppRuntimeService),
      app,
      user,
      wallet,
      pushManifest,
      answerChainWithActiveDeployment: (dseq: string) => {
        const reader = container.resolve(DeploymentReaderService);
        const deployment = activeDeploymentOf(wallet.address as string, dseq);
        vi.spyOn(reader, "findByWalletAndDseq").mockResolvedValue(deployment);
        vi.spyOn(reader, "findByWalletAndDseqWithoutProviderStatus").mockResolvedValue(deployment);
        vi.spyOn(reader, "findWithGroupSpecsByWalletAndDseq").mockResolvedValue({ deployment, groupSpecs: null });
      },
      findSetting: async (dseq: string) => await deploymentSettingRepository.findOneBy({ userId: user.id, dseq })
    };
  }
});
