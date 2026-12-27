import { manifestToSortedJSON, type SDLInput, yaml } from "@akashnetwork/chain-sdk";
import { Deployment } from "@akashnetwork/database/dbSchemas/akash";
import type { Bid, DeploymentInfo } from "@akashnetwork/http-sdk";
import { createMongoAbility, type MongoAbility } from "@casl/ability";
import { faker } from "@faker-js/faker";
import createError, { NotFound } from "http-errors";
import nock from "nock";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { container } from "tsyringe";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { ActivityRepository } from "@src/activity/repositories/activity/activity.repository";
import { startJobQueues } from "@src/app/providers/jobs.provider";
import type { ApiKeyOutput } from "@src/auth/repositories/api-key/api-key.repository";
import { ApiKeyAuthService } from "@src/auth/services/api-key/api-key-auth.service";
import { AuthService } from "@src/auth/services/auth.service";
import { UserAuthTokenService } from "@src/auth/services/user-auth-token/user-auth-token.service";
import { EnableDeploymentAlertCommand } from "@src/billing/commands/enable-deployment-alert.command";
import { FundDeploymentCommand } from "@src/billing/commands/fund-deployment.command";
import type { UserWalletOutput } from "@src/billing/repositories";
import { UserWalletRepository } from "@src/billing/repositories";
import { ManagedSignerService } from "@src/billing/services";
import { TxOutcomeUnknownError } from "@src/billing/services/external-signer-http-sdk/tx-outcome.error";
import { BlockHttpService } from "@src/chain/services/block-http/block-http.service";
import { CORE_CONFIG, JOB_NAME, type JobPayload } from "@src/core";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { type CreateDeploymentAcceptedResponse, deploymentListMaxLimit } from "@src/deployment/http-schemas/deployment.schema";
import { DeploymentSettingRepository } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import { CloseDeployment, closeDeploymentKeyFor } from "@src/deployment/services/close-deployment/close-deployment.job";
import { CreateDeploymentHandler } from "@src/deployment/services/create-deployment/create-deployment.handler";
import { CreateDeployment, createDeploymentKeyFor } from "@src/deployment/services/create-deployment/create-deployment.job";
import { DeploymentConfigService } from "@src/deployment/services/deployment-config/deployment-config.service";
import { DeploymentReaderService, MAX_SEARCHABLE_DEPLOYMENTS } from "@src/deployment/services/deployment-reader/deployment-reader.service";
import { ReconcileDeploymentClose } from "@src/deployment/services/reconcile-deployment-close/reconcile-deployment-close.job";
import { ReconcileDeploymentCreate } from "@src/deployment/services/reconcile-deployment-create/reconcile-deployment-create.job";
import { ScreenUserGpuDeployment, screenUserGpuDeploymentKeyFor } from "@src/deployment/services/screen-user-gpu-deployment/screen-user-gpu-deployment.handler";
import { SdlService } from "@src/deployment/services/sdl/sdl.service";
import { SdlReferenceService } from "@src/deployment/services/sdl-reference/sdl-reference.service";
import { SdlSecretsService } from "@src/deployment/services/sdl-secrets/sdl-secrets.service";
import { failedCloseActivityOf, systemClosedActivityOf } from "@src/deployment/utils/close-activity/close-activity";
import { MAX_DEPLOYMENT_NAME_LENGTH } from "@src/deployment/utils/deployment-name/deployment-name";
import { ProjectRepository } from "@src/organization/repositories/project/project.repository";
import { PersonalOrganizationService } from "@src/organization/services/personal-organization/personal-organization.service";
import { ProviderService } from "@src/provider/services/provider/provider.service";
import { app } from "@src/rest-app";
import type { RestAkashDeploymentInfoResponse } from "@src/types/rest";
import type { UserOutput } from "@src/user/repositories";
import { UserRepository } from "@src/user/repositories";
import { deploymentVersion, marketVersion } from "@src/utils/constants";

import { registerFakeSdlSecretsKms, warmSealingKeyAsBootWould } from "@test/mocks/sdl-secrets-kms.mock";
import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { createApiKey } from "@test/seeders/api-key.seeder";
import { createBid } from "@test/seeders/bid.seeder";
import { createDseq, seedDeploymentSetting } from "@test/seeders/db/deployment-setting.seeder";
import { seedTemplate, seedTemplateVersion } from "@test/seeders/db/template.seeder";
import { createDeployment } from "@test/seeders/deployment.seeder";
import { createDeploymentGroup } from "@test/seeders/deployment-group.seeder";
import { createDeploymentGroupResource } from "@test/seeders/deployment-group-resource.seeder";
import {
  createDeploymentInfoErrorSeed,
  createDeploymentInfoGroupSeed,
  createDeploymentInfoGroupsFromSdl,
  createDeploymentInfoSeed
} from "@test/seeders/deployment-info.seeder";
import { createLease } from "@test/seeders/lease.seeder";
import { createManyLeaseApiResponses } from "@test/seeders/lease-api-response.seeder";
import { createLeaseGpuOffer } from "@test/seeders/lease-gpu-offer.seeder";
import { createLeaseGpuReading } from "@test/seeders/lease-gpu-reading.seeder";
import { createLeaseStatus } from "@test/seeders/lease-status.seeder";
import { createProvider } from "@test/seeders/provider.seeder";
import { createUser } from "@test/seeders/user.seeder";
import { createUserWallet } from "@test/seeders/user-wallet.seeder";
import { findJobRows, type JobRow, runAsUser } from "@test/services/job-queue-harness";

const OVERSIZED_FILLER = "z".repeat(4096);
const HELLO_WORLD_SDL = fs.readFileSync(path.resolve(__dirname, "../mocks/hello-world-sdl.yml"), "utf8");
const GPU_SDL = HELLO_WORLD_SDL.replace(
  "          - size: 512Mi\n",
  "          - size: 512Mi\n        gpu:\n          units: 1\n          attributes:\n            vendor:\n              nvidia:\n                - model: h100\n"
);
const CLIENT_MANIFEST = '{"client":"supplied"}';

registerFakeSdlSecretsKms();

describe("Deployments API", () => {
  const userRepository = container.resolve(UserRepository);
  const apiKeyAuthService = container.resolve(ApiKeyAuthService);
  const userWalletRepository = container.resolve(UserWalletRepository);
  const providerService = container.resolve(ProviderService);
  const blockHttpService = container.resolve(BlockHttpService);
  const signerService = container.resolve(ManagedSignerService);
  const deploymentReaderService = container.resolve(DeploymentReaderService);
  const activityRepository = container.resolve(ActivityRepository);

  let currentUser: UserOutput;
  let knownUsers: Record<string, UserOutput>;
  let knownApiKeys: Record<string, ApiKeyOutput>;
  let knownWallets: Record<string, UserWalletOutput[]>;
  let allWallets: UserWalletOutput[];
  let currentHeight: number;

  beforeAll(async () => {
    await startJobQueues();
    await warmSealingKeyAsBootWould();
  }, 20_000);

  beforeEach(() => {
    knownUsers = {};
    knownApiKeys = {};
    knownWallets = {};
    allWallets = [];
    currentHeight = faker.number.int({ min: 1000000, max: 10000000 });

    vi.spyOn(userRepository, "findById").mockImplementation(async (id: string) => {
      return Promise.resolve(
        knownUsers[id]
          ? {
              ...knownUsers[id],
              trial: false,
              userWallets: { isTrialing: false }
            }
          : undefined
      );
    });

    vi.spyOn(apiKeyAuthService, "getAndValidateApiKeyFromHeader").mockImplementation(async (key: string | undefined) => {
      return knownApiKeys[key!];
    });

    vi.spyOn(blockHttpService, "getCurrentHeight").mockResolvedValue(currentHeight);

    vi.spyOn(userWalletRepository, "findOneBy").mockImplementation(async (query: Partial<UserWalletOutput> | undefined) => {
      return Promise.resolve(allWallets.find(wallet => wallet.address === query?.address));
    });

    const fakeWalletRepository = {
      findByUserId: async (id: string) => {
        return Promise.resolve(knownWallets[id]);
      },
      findOneByUserId: async (id: string) => {
        return Promise.resolve(knownWallets[id][0]);
      },
      findOneUsedBy: async (id: string) => {
        return Promise.resolve(knownWallets[id][0]);
      },
      findById: async (id: number) => {
        return Promise.resolve(allWallets.find(wallet => wallet.id === id));
      },
      findFirst: async () => {
        return Promise.resolve(knownWallets[currentUser.id][0]);
      },
      withReservationWallets() {
        return this;
      }
    } as unknown as UserWalletRepository;

    vi.spyOn(userWalletRepository, "accessibleBy").mockReturnValue(fakeWalletRepository);
    vi.spyOn(userWalletRepository, "unscoped").mockReturnValue(fakeWalletRepository);

    vi.spyOn(signerService, "executeDerivedDecodedTxByUserId").mockResolvedValue({
      code: 200,
      transactionHash: "fake-transaction-hash",
      hash: "fake-transaction-hash",
      rawLog: "fake-raw-log"
    });
    vi.spyOn(signerService, "executeDecodedTxByUserWallet").mockResolvedValue({
      code: 200,
      transactionHash: "fake-transaction-hash",
      hash: "fake-transaction-hash",
      rawLog: "fake-raw-log"
    });

    vi.spyOn(signerService, "assertCanBroadcast").mockResolvedValue(undefined);
    vi.spyOn(signerService, "assertCanBroadcastByUserWallet").mockResolvedValue(undefined);

    vi.spyOn(providerService, "sendManifest").mockResolvedValue(true);
    vi.spyOn(providerService, "getLeaseStatus").mockResolvedValue(createLeaseStatus());
    vi.spyOn(providerService, "assertReachable").mockResolvedValue(undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    nock.cleanAll();
  });

  afterAll(async () => {
    await container.dispose();
    vi.restoreAllMocks();
    nock.cleanAll();
  });

  async function mockPersistedUser({ address = "akash13265twfqejnma6cc93rw5dxk4cldyz2zyy8cdm", isTrialing }: { address?: string; isTrialing?: boolean } = {}) {
    const dbUser = await userRepository.create({ userId: faker.string.uuid() });
    const organization = await container.resolve(PersonalOrganizationService).ensureForUser(dbUser);
    const userApiKeySecret = faker.word.noun();
    const user = createUser({ id: dbUser.id, userId: dbUser.userId ?? undefined });
    const apiKey = createApiKey({ userId: dbUser.id, organizationId: organization.id });
    const defaultProject = await container.resolve(ProjectRepository).findDefaultByOrganizationId(organization.id);
    const filing = { organizationId: organization.id, projectId: defaultProject!.id };
    const wallets = [createUserWallet({ userId: dbUser.id, organizationId: organization.id, address, isTrialing })];

    currentUser = user;
    knownUsers[dbUser.id] = user;
    knownApiKeys[userApiKeySecret] = apiKey;
    knownWallets[dbUser.id] = wallets;
    allWallets.push(...wallets);

    return { user, userApiKeySecret, wallets, filing };
  }

  async function runAsWorker(handler: CreateDeploymentHandler, job: JobRow<JobPayload<CreateDeployment>>) {
    const executionContextService = container.resolve(ExecutionContextService);

    await executionContextService.runWithContext(async () => {
      executionContextService.set("CURRENT_USER", createUser({ userId: "system:bg-job-user" }));
      executionContextService.set("ABILITY", createMongoAbility<MongoAbility>(handler.requiresPermission(job.data)));

      await handler.handle(job.data, { id: randomUUID(), retryCount: job.retry_count, retryLimit: job.retry_limit });
    });
  }

  async function createGpuDeployment(credentials: Record<string, string>) {
    return await app.request("/v1/deployments", {
      method: "POST",
      body: JSON.stringify({ data: { sdl: GPU_SDL } }),
      headers: new Headers({ "Content-Type": "application/json", ...credentials })
    });
  }

  async function createInBackground(userApiKeySecret: string) {
    return await app.request("/v1/deployments?async=true", {
      method: "POST",
      body: JSON.stringify({ data: { sdl: HELLO_WORLD_SDL } }),
      headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
    });
  }

  async function createOneClickInBackground(credentials: Record<string, string>) {
    return await app.request("/v1/deployments?async=true&autoLease=true", {
      method: "POST",
      body: JSON.stringify({ data: { sdl: HELLO_WORLD_SDL } }),
      headers: new Headers({ "Content-Type": "application/json", ...credentials })
    });
  }

  async function closeInBackground(dseq: string, userApiKeySecret: string, { batchId }: { batchId?: string } = {}) {
    return await app.request(`/v1/deployments/${dseq}?async=true${batchId ? `&batchId=${batchId}` : ""}`, {
      method: "DELETE",
      headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
    });
  }

  async function setupDeploymentInfoMock(wallets: UserWalletOutput[], dseq: string, deploymentInfo?: RestAkashDeploymentInfoResponse) {
    const address = wallets[0].address;
    const defaultDeploymentInfo =
      deploymentInfo ||
      createDeploymentInfoSeed({
        owner: address!,
        dseq,
        groups: createDeploymentInfoGroupsFromSdl({ sdl: HELLO_WORLD_SDL, owner: address!, dseq })
      });

    nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
      .persist()
      .get(`/akash/deployment/${deploymentVersion}/deployments/list?filters.owner=${address}`)
      .reply(200, {
        deployments: [defaultDeploymentInfo]
      });

    nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
      .persist()
      .get(`/akash/deployment/${deploymentVersion}/deployments/info?id.owner=${address}&id.dseq=${dseq}`)
      .reply(200, defaultDeploymentInfo);

    nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
      .persist()
      .get(`/akash/deployment/${deploymentVersion}/deployments/info?id.owner=${address}&id.dseq=9876`)
      .reply(404, {
        code: 404,
        message: "Deployment not found"
      });

    nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
      .persist()
      .get(
        `/akash/deployment/${deploymentVersion}/deployments/list?filters.owner=${address}&pagination.limit=1&pagination.offset=0&pagination.count_total=true&pagination.reverse=false&filters.state=active`
      )
      .reply(200, {
        deployments: [defaultDeploymentInfo],
        pagination: {
          total: 1,
          next_key: null
        }
      });
    await createDeployment({ owner: wallets[0].address!, dseq });

    const leases = createManyLeaseApiResponses(2, {
      owner: address!,
      dseq,
      state: "active"
    });

    nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
      .persist()
      .get(`/akash/market/${marketVersion}/leases/list?filters.owner=${address}&filters.dseq=${dseq}`)
      .reply(200, { leases });
    nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
      .persist()
      .get(`/akash/market/${marketVersion}/leases/list?filters.owner=${address}&filters.dseq=${dseq}&pagination.limit=1000`)
      .reply(200, { leases });
    nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
      .persist()
      .get(`/akash/market/${marketVersion}/leases/list?filters.owner=${address}&filters.dseq=9876&pagination.limit=1000`)
      .reply(404, {
        code: 404,
        message: "Leases not found"
      });
    nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
      .persist()
      .get(`/akash/market/${marketVersion}/leases/list?filters.owner=${address}&filters.state=active&pagination.limit=1000`)
      .reply(200, { leases, pagination: { next_key: null, total: String(leases.length) } });

    return { deploymentInfo: defaultDeploymentInfo, leases };
  }

  function setupDeploymentListMock(wallets: UserWalletOutput[], count: number = 2, state: string = "active") {
    const address = wallets[0].address;
    const deployments: RestAkashDeploymentInfoResponse[] = [];
    const dseqs = faker.helpers.uniqueArray(() => faker.string.numeric(8), count);

    for (let i = 0; i < count; i++) {
      const dseq = dseqs[i];
      const deploymentInfo = createDeploymentInfoSeed({
        owner: address!,
        dseq,
        state
      });

      deployments.push(deploymentInfo);

      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .get(`/akash/deployment/${deploymentVersion}/deployments/info?id.owner=${address}&id.dseq=${dseq}`)
        .reply(200, deploymentInfo);

      const leases = createManyLeaseApiResponses(2, {
        owner: address!,
        dseq,
        state: "active"
      });

      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .get(`/akash/market/${marketVersion}/leases/list?filters.owner=${address}&filters.dseq=${dseq}`)
        .reply(200, { leases });
    }

    return deployments;
  }

  describe("GET /v1/deployments", () => {
    it("returns deployment by dseq", async () => {
      const dseq = "1234";
      const { userApiKeySecret, wallets } = await mockPersistedUser();
      await setupDeploymentInfoMock(wallets, dseq);

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: unknown };
      expect(result.data).toEqual({
        deployment: expect.any(Object),
        escrow_account: expect.any(Object),
        leases: expect.arrayContaining([expect.any(Object)]),
        name: null,
        consoleSettings: null
      });
    });

    it("returns the gpus the console read for the lease it read them from", async () => {
      const dseq = faker.string.numeric({ length: 8, allowLeadingZeros: false });
      const { userApiKeySecret, user, wallets, filing } = await mockPersistedUser();
      const { leases } = await setupDeploymentInfoMock(wallets, dseq);
      const { id } = leases[0].lease;
      await seedDeploymentSetting({
        userId: user.id,
        ...filing,
        dseq,
        detectedGpus: [createLeaseGpuReading({ gseq: id.gseq, oseq: id.oseq, provider: id.provider })]
      });

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: { leases: Array<{ id: { provider: string }; detectedGpus?: unknown }> } };
      const read = result.data.leases.find(lease => lease.id.provider === id.provider);
      const unread = result.data.leases.find(lease => lease.id.provider !== id.provider);

      expect(read?.detectedGpus).toEqual({
        services: [{ service: "web", gpus: [{ vendor: "nvidia", model: "h100", displayName: "H100", memoryMb: 81559, interface: "sxm", count: 1 }] }],
        driverVersion: "550.54.15",
        detectedAt: expect.any(String)
      });
      expect(unread).not.toHaveProperty("detectedGpus");
    });

    it("returns the gpus the lease's bid offered for the lease it was recorded for", async () => {
      const dseq = faker.string.numeric({ length: 8, allowLeadingZeros: false });
      const { userApiKeySecret, user, wallets, filing } = await mockPersistedUser();
      const { leases } = await setupDeploymentInfoMock(wallets, dseq);
      const { id } = leases[0].lease;
      await seedDeploymentSetting({
        userId: user.id,
        ...filing,
        dseq,
        offeredGpus: [
          createLeaseGpuOffer({
            gseq: id.gseq,
            oseq: id.oseq,
            provider: id.provider,
            bseq: id.bseq,
            resources: [
              { resourceId: 1, replicas: 1, unitsPerReplica: 8, attributes: [{ key: "vendor/nvidia/model/a100/ram/80Gi/interface/sxm", value: "true" }] }
            ]
          })
        ]
      });

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: { leases: Array<{ id: { provider: string }; offeredGpus?: unknown }> } };
      const recorded = result.data.leases.find(lease => lease.id.provider === id.provider);
      const unrecorded = result.data.leases.find(lease => lease.id.provider !== id.provider);

      expect(recorded?.offeredGpus).toEqual({
        gpus: [{ vendor: "nvidia", model: "a100", displayName: "A100", ram: "80Gi", interface: "sxm", count: 8 }],
        recordedAt: expect.any(String)
      });
      expect(recorded).not.toHaveProperty("detectedGpus");
      expect(unrecorded).not.toHaveProperty("offeredGpus");
    });

    it("does not return another user's gpu readings", async () => {
      const dseq = faker.string.numeric({ length: 8, allowLeadingZeros: false });
      const { userApiKeySecret, wallets } = await mockPersistedUser();
      const { leases } = await setupDeploymentInfoMock(wallets, dseq);
      const other = await mockPersistedUser();
      const { id } = leases[0].lease;
      await seedDeploymentSetting({
        userId: other.user.id,
        dseq,
        detectedGpus: [createLeaseGpuReading({ gseq: id.gseq, oseq: id.oseq, provider: id.provider })]
      });

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      const result = (await response.json()) as { data: { leases: Array<{ detectedGpus?: unknown }> } };
      expect(result.data.leases.every(lease => !("detectedGpus" in lease))).toBe(true);
    });

    it("returns what the console recorded for the deployment", async () => {
      const dseq = faker.string.numeric({ length: 8, allowLeadingZeros: false });
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      await setupDeploymentInfoMock(wallets, dseq);
      const sdl = `version: '2.0' # ${faker.string.uuid()}`;
      await runAsUser(user, () => container.resolve(DeploymentSettingRepository).upsertDefinition({ userId: user.id, dseq, sdl, manifestVersion: "BAUG" }));

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: { consoleSettings: unknown } };
      expect(result.data.consoleSettings).toEqual({ sdl, definition: yaml.raw(sdl), manifestVersion: "BAUG", templateId: null, templateVersion: null });
    });

    it("returns the gallery template the console recorded for the deployment", async () => {
      const dseq = faker.string.numeric({ length: 8, allowLeadingZeros: false });
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      await setupDeploymentInfoMock(wallets, dseq);
      await runAsUser(user, () =>
        container
          .resolve(DeploymentSettingRepository)
          .upsertDefinition({ userId: user.id, dseq, sdl: "version: '2.0'", manifestVersion: "BAUG", templateId: "akash-network-awesome-akash-sdxl" })
      );

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: { consoleSettings: unknown } };
      expect(result.data.consoleSettings).toMatchObject({ templateId: "akash-network-awesome-akash-sdxl" });
    });

    it("names the console template version the deployment was created from", async () => {
      const dseq = faker.string.numeric({ length: 8, allowLeadingZeros: false });
      const { userApiKeySecret, user, wallets, filing } = await mockPersistedUser();
      await setupDeploymentInfoMock(wallets, dseq);
      const template = await seedTemplate({ userId: user.userId, ...filing, title: "Nginx" });
      const firstVersion = await seedTemplateVersion({ templateId: template.id, version: 1, isCurrent: false });
      await seedTemplateVersion({ templateId: template.id, version: 2 });
      await runAsUser(user, () =>
        container
          .resolve(DeploymentSettingRepository)
          .upsertDefinition({ userId: user.id, dseq, sdl: "version: '2.0'", manifestVersion: "BAUG", templateVersionId: firstVersion.id })
      );

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: { consoleSettings: unknown } };
      expect(result.data.consoleSettings).toMatchObject({ templateId: null, templateVersion: { templateId: template.id, title: "Nginx", version: 1 } });
    });

    it("names no console template the reader cannot read", async () => {
      const dseq = faker.string.numeric({ length: 8, allowLeadingZeros: false });
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      await setupDeploymentInfoMock(wallets, dseq);
      const otherUsersTitle = `Private ${faker.string.uuid()}`;
      const otherUsersTemplate = await seedTemplate({ userId: faker.string.uuid(), title: otherUsersTitle, visibility: "private" });
      const otherUsersVersion = await seedTemplateVersion({ templateId: otherUsersTemplate.id });
      await runAsUser(user, () =>
        container
          .resolve(DeploymentSettingRepository)
          .upsertDefinition({ userId: user.id, dseq, sdl: "version: '2.0'", manifestVersion: "BAUG", templateVersionId: otherUsersVersion.id })
      );

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const body = await response.json();
      expect((body as { data: { consoleSettings: unknown } }).data.consoleSettings).toMatchObject({ templateVersion: null });
      expect(JSON.stringify(body)).not.toContain(otherUsersTitle);
    });

    it("reads a deployment for which the console recorded nothing", async () => {
      const dseq = faker.string.numeric({ length: 8, allowLeadingZeros: false });
      const { userApiKeySecret, wallets } = await mockPersistedUser();
      await setupDeploymentInfoMock(wallets, dseq);

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: { deployment: unknown; consoleSettings: unknown } };
      expect(result.data.deployment).toEqual(expect.any(Object));
      expect(result.data.consoleSettings).toBeNull();
    });

    it("reads a deployment whose settings row carries no sdl", async () => {
      const dseq = faker.string.numeric({ length: 8, allowLeadingZeros: false });
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      await setupDeploymentInfoMock(wallets, dseq);
      await runAsUser(user, () => container.resolve(DeploymentSettingRepository).create({ userId: user.id, dseq }));

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: { consoleSettings: unknown } };
      expect(result.data.consoleSettings).toBeNull();
    });

    it("hands back none of what another user recorded for the same dseq", async () => {
      const dseq = faker.string.numeric({ length: 8, allowLeadingZeros: false });
      const owner = await mockPersistedUser();
      const otherUsersSdl = `version: '2.0' # ${faker.string.uuid()}`;
      await runAsUser(owner.user, () =>
        container.resolve(DeploymentSettingRepository).upsertDefinition({ userId: owner.user.id, dseq, sdl: otherUsersSdl, manifestVersion: "BAUG" })
      );
      const reader = await mockPersistedUser();
      await setupDeploymentInfoMock(reader.wallets, dseq);

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": reader.userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const body = await response.json();
      expect((body as { data: { consoleSettings: unknown } }).data.consoleSettings).toBeNull();
      expect(JSON.stringify(body)).not.toContain(otherUsersSdl);
    });

    it("hands each user their own console settings for the same dseq", async () => {
      const dseq = faker.string.numeric({ length: 8, allowLeadingZeros: false });
      const deploymentSettingRepository = container.resolve(DeploymentSettingRepository);
      const first = await mockPersistedUser();
      const firstSdl = `version: '2.0' # ${faker.string.uuid()}`;
      await runAsUser(first.user, () => deploymentSettingRepository.upsertDefinition({ userId: first.user.id, dseq, sdl: firstSdl, manifestVersion: "BAUG" }));
      const second = await mockPersistedUser();
      const secondSdl = `version: '2.0' # ${faker.string.uuid()}`;
      await runAsUser(second.user, () =>
        deploymentSettingRepository.upsertDefinition({ userId: second.user.id, dseq, sdl: secondSdl, manifestVersion: "BAUH" })
      );
      await setupDeploymentInfoMock(second.wallets, dseq);

      const readAs = async (apiKey: string) => {
        const response = await app.request(`/v1/deployments/${dseq}`, {
          method: "GET",
          headers: new Headers({ "Content-Type": "application/json", "x-api-key": apiKey })
        });
        return (await response.json()) as { data: { consoleSettings: { sdl: string } | null } };
      };

      expect((await readAs(first.userApiKeySecret)).data.consoleSettings).toEqual({
        sdl: firstSdl,
        definition: yaml.raw(firstSdl),
        manifestVersion: "BAUG",
        templateId: null,
        templateVersion: null
      });
      expect((await readAs(second.userApiKeySecret)).data.consoleSettings).toEqual({
        sdl: secondSdl,
        definition: yaml.raw(secondSdl),
        manifestVersion: "BAUH",
        templateId: null,
        templateVersion: null
      });
    });

    it("returns the name the console recorded for the deployment", async () => {
      const dseq = faker.string.numeric({ length: 8, allowLeadingZeros: false });
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      await setupDeploymentInfoMock(wallets, dseq);
      await runAsUser(user, () =>
        container.resolve(DeploymentSettingRepository).upsertDefinition({ userId: user.id, dseq, sdl: "version: '2.0'", manifestVersion: "BAUG", name: "web" })
      );

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: { name: unknown } };
      expect(result.data.name).toBe("web");
    });

    it("returns the name of a deployment the console holds no sdl for, which reports no console settings", async () => {
      const dseq = faker.string.numeric({ length: 8, allowLeadingZeros: false });
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      await setupDeploymentInfoMock(wallets, dseq);
      await runAsUser(user, () => container.resolve(DeploymentSettingRepository).create({ userId: user.id, dseq, name: "named only" }));

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: { name: unknown; consoleSettings: unknown } };
      expect(result.data).toMatchObject({ name: "named only", consoleSettings: null });
    });

    it("returns no name for a deployment recorded before the console named them", async () => {
      const dseq = faker.string.numeric({ length: 8, allowLeadingZeros: false });
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      await setupDeploymentInfoMock(wallets, dseq);
      await runAsUser(user, () =>
        container.resolve(DeploymentSettingRepository).upsertDefinition({ userId: user.id, dseq, sdl: "version: '2.0'", manifestVersion: "BAUG" })
      );

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: { name: unknown } };
      expect(result.data.name).toBeNull();
    });

    it("returns 404 for an error in deployment info", async () => {
      const dseq = "1234";
      const { userApiKeySecret, wallets } = await mockPersistedUser();
      await setupDeploymentInfoMock(wallets, dseq, createDeploymentInfoErrorSeed());

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(404);
      const result = await response.json();
      expect(result).toEqual({
        error: "NotFoundError",
        message: "Deployment not found",
        code: "not_found",
        type: "client_error"
      });
    });

    it("returns 401 for an unauthenticated request", async () => {
      const response = await app.request("/v1/deployments/1234", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json" })
      });

      expect(response.status).toBe(401);
      const result = await response.json();
      expect(result).toEqual({
        error: "UnauthorizedError",
        message: "Unauthorized",
        code: "unauthorized",
        type: "client_error"
      });
    });

    it("returns 400 for invalid dseq 'undefined'", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await app.request("/v1/deployments/undefined", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
      const result = (await response.json()) as { data: { path: string[]; message: string }[] };
      expect(result.data.find(error => error.path.join(".") === "dseq")?.message).toContain("Expected bigint, received string");
    });

    it("returns 400 for invalid dseq with non-numeric characters", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await app.request("/v1/deployments/abc123", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
      const result = (await response.json()) as { data: { path: string[]; message: string }[] };
      expect(result.data.find(error => error.path.join(".") === "dseq")?.message).toContain("Expected bigint, received string");
    });

    it("returns 400 for a dseq past the largest the chain stores", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await app.request("/v1/deployments/18446744073709551616", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
      const result = (await response.json()) as { data: { path: string[]; message: string }[] };
      expect(result.data.find(error => error.path.join(".") === "dseq")?.message).toContain("less than or equal to 18446744073709551615");
    });

    it("returns the first page of deployments when skip and limit are not provided", async () => {
      const { userApiKeySecret, wallets } = await mockPersistedUser();
      const deployments = setupDeploymentListMock(wallets, 2);

      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .persist()
        .get(/\/akash\/deployment\/v1beta4\/deployments\/list\?.*/)
        .reply(200, {
          deployments,
          pagination: {
            total: deployments.length,
            next_key: null
          }
        });

      const response = await app.request("/v1/deployments", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: unknown };
      expect(result.data).toEqual({
        deployments: expect.arrayContaining([
          expect.objectContaining({
            deployment: expect.any(Object),
            escrow_account: expect.any(Object),
            leases: expect.arrayContaining([expect.any(Object)])
          })
        ]),
        pagination: {
          total: expect.any(Number),
          skip: 0,
          limit: expect.any(Number),
          hasMore: false
        }
      });
    });

    it("returns each listed deployment's name, and null for one recorded before the console named them", async () => {
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      const deployments = setupDeploymentListMock(wallets, 2);
      const [named, unnamed] = (deployments as DeploymentInfo[]).map(({ deployment }) => deployment.id.dseq);
      const deploymentSettingRepository = container.resolve(DeploymentSettingRepository);
      await runAsUser(user, async () => {
        await deploymentSettingRepository.upsertDefinition({ userId: user.id, dseq: named, sdl: "version: '2.0'", manifestVersion: "BAUG", name: "web" });
        await deploymentSettingRepository.upsertDefinition({ userId: user.id, dseq: unnamed, sdl: "version: '2.0'", manifestVersion: "BAUG" });
      });

      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .persist()
        .get(/\/akash\/deployment\/v1beta4\/deployments\/list\?.*/)
        .reply(200, { deployments, pagination: { total: deployments.length, next_key: null } });

      const response = await app.request("/v1/deployments", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: { deployments: { deployment: { id: { dseq: string } }; name: string | null }[] } };
      const nameByDseq = new Map(result.data.deployments.map(item => [item.deployment.id.dseq, item.name]));
      expect(nameByDseq.get(named)).toBe("web");
      expect(nameByDseq.get(unnamed)).toBeNull();
    });

    it("returns paginated list of deployments when skip and limit are provided", async () => {
      const { userApiKeySecret, wallets } = await mockPersistedUser();
      const deployments = setupDeploymentListMock(wallets, 2, "active");

      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .persist()
        .get(/\/akash\/deployment\/v1beta4\/deployments\/list\?.*/)
        .reply(200, {
          deployments: deployments.slice(0, 1),
          pagination: {
            total: "1",
            next_key: "cursor"
          }
        });

      const response = await app.request("/v1/deployments?skip=0&limit=1", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: unknown };
      expect(result.data).toEqual({
        deployments: [
          expect.objectContaining({
            deployment: expect.any(Object),
            escrow_account: expect.any(Object),
            leases: expect.arrayContaining([expect.any(Object)])
          })
        ],
        pagination: {
          total: expect.any(Number),
          skip: 0,
          limit: 1,
          hasMore: true
        }
      });
    });

    it("reports no further page when the chain offers no cursor, however many it says there are", async () => {
      const { userApiKeySecret, wallets } = await mockPersistedUser();
      const deployments = setupDeploymentListMock(wallets, 2, "active");

      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .persist()
        .get(/\/akash\/deployment\/v1beta4\/deployments\/list\?.*/)
        .reply(200, { deployments: deployments.slice(0, 1), pagination: { total: "99", next_key: null } });

      const response = await app.request("/v1/deployments?skip=0&limit=1", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: { pagination: { hasMore: boolean } } };
      expect(result.data.pagination.hasMore).toBe(false);
    });

    it("asks the chain for a page no larger than the cap when the request names no limit", async () => {
      const { userApiKeySecret, wallets } = await mockPersistedUser();
      const deployments = setupDeploymentListMock(wallets, 1, "active");
      const requestedUris: string[] = [];

      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .persist()
        .get(/\/akash\/deployment\/v1beta4\/deployments\/list\?.*/)
        .reply(200, function replyToDeploymentList(uri) {
          requestedUris.push(uri);
          return { deployments, pagination: { total: String(deployments.length), next_key: null } };
        });

      const response = await app.request("/v1/deployments", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      expect(new URL(requestedUris[0], "http://chain").searchParams.get("pagination.limit")).toBe(String(deploymentListMaxLimit));
      const result = (await response.json()) as { data: { pagination: { limit: number; skip: number } } };
      expect(result.data.pagination).toMatchObject({ limit: deploymentListMaxLimit, skip: 0 });
    });

    it("lists closed deployments from the console's index, newest first, with their count, asking the chain nothing", async () => {
      const { userApiKeySecret, address, chainRequests } = await setupArchive();
      const [, middle, newest] = await seedClosedDeployments(address, 3);
      await createDeployment({ owner: address, dseq: String(Number(newest.dseq) + 1), closedHeight: undefined });

      const response = await app.request("/v1/deployments?state=closed&reverse=true&limit=2", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as ListResult;
      expect(result.data.deployments.map(item => item.deployment.id.dseq)).toEqual([newest.dseq, middle.dseq]);
      expect(result.data.deployments.map(item => item.deployment.state)).toEqual(["closed", "closed"]);
      expect(result.data.pagination).toEqual({ total: 3, skip: 0, limit: 2, hasMore: true });
      expect(chainRequests).toEqual([]);
    });

    it("lists the oldest closed deployment first unless the caller reverses the order, and pages on from there", async () => {
      const { userApiKeySecret, address } = await setupArchive();
      const [, middle, newest] = await seedClosedDeployments(address, 3);

      const response = await app.request("/v1/deployments?state=closed&skip=1&limit=2", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as ListResult;
      expect(result.data.deployments.map(item => item.deployment.id.dseq)).toEqual([middle.dseq, newest.dseq]);
      expect(result.data.pagination).toEqual({ total: 3, skip: 1, limit: 2, hasMore: false });
    });

    it("returns each archived deployment's resources and leases as the console's index holds them", async () => {
      const { userApiKeySecret, address, chainRequests } = await setupArchive();
      const [deployment] = await seedClosedDeployments(address, 1);
      const group = await createDeploymentGroup({ deploymentId: deployment.id, owner: address, dseq: deployment.dseq, gseq: 1 });
      await createDeploymentGroupResource({ deploymentGroupId: group.id, cpuUnits: 500, gpuUnits: 1, gpuVendor: "nvidia", gpuModel: "h100" });
      const provider = await createProvider();
      await createLease({
        deploymentId: deployment.id,
        deploymentGroupId: group.id,
        owner: address,
        dseq: deployment.dseq,
        gseq: 1,
        oseq: 1,
        bseq: 2,
        providerAddress: provider.owner,
        createdHeight: 100,
        closedHeight: 200,
        denom: "uact"
      });

      const response = await app.request("/v1/deployments?state=closed", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as ListResult;
      const [item] = result.data.deployments;
      expect(item.groups[0].group_spec.resources[0].resource).toMatchObject({
        cpu: { units: { val: "500" } },
        gpu: { units: { val: "1" }, attributes: [{ key: "vendor/nvidia/model/h100", value: "true" }] }
      });
      expect(item.leases).toEqual([
        expect.objectContaining({
          id: { owner: address, dseq: deployment.dseq, gseq: 1, oseq: 1, provider: provider.owner, bseq: 2 },
          state: "closed",
          created_at: "100",
          closed_on: "200"
        })
      ]);
      expect(chainRequests).toEqual([]);
    });

    it("searches the whole archive by the name the console holds, whatever case it is typed in, and counts the matches", async () => {
      const { userApiKeySecret, user, address, chainRequests } = await setupArchive();
      const [named, otherNamed] = await seedClosedDeployments(address, 3);
      const deploymentSettingRepository = container.resolve(DeploymentSettingRepository);
      await runAsUser(user, async () => {
        await deploymentSettingRepository.upsertName({ userId: user.id, dseq: named.dseq, name: "my-web-app" });
        await deploymentSettingRepository.upsertName({ userId: user.id, dseq: otherNamed.dseq, name: "database" });
      });

      const response = await app.request("/v1/deployments?state=closed&search=WEB", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as ListResult;
      expect(result.data.deployments.map(item => [item.deployment.id.dseq, item.name])).toEqual([[named.dseq, "my-web-app"]]);
      expect(result.data.pagination).toMatchObject({ total: 1, hasMore: false });
      expect(chainRequests).toEqual([]);
    });

    it("searches the whole archive by dseq", async () => {
      const { userApiKeySecret, address } = await setupArchive();
      const [, sought] = await seedClosedDeployments(address, 3);

      const response = await app.request(`/v1/deployments?state=closed&search=${sought.dseq}`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as ListResult;
      expect(result.data.deployments.map(item => item.deployment.id.dseq)).toEqual([sought.dseq]);
      expect(result.data.pagination).toMatchObject({ total: 1, hasMore: false });
    });

    it("searches an archive holding more deployments than an active search spans rather than refusing it", async () => {
      const { userApiKeySecret, user, address } = await setupArchive();
      const firstDseq = faker.number.int({ min: 10_000_000, max: 20_000_000 });
      await Deployment.bulkCreate(
        Array.from({ length: MAX_SEARCHABLE_DEPLOYMENTS + 1 }, (_, index) => ({
          owner: address,
          dseq: String(firstDseq + index),
          createdHeight: 100,
          closedHeight: 200,
          balance: 0,
          deposit: 0,
          denom: "uact",
          withdrawnAmount: 0
        }))
      );
      const sought = String(firstDseq + MAX_SEARCHABLE_DEPLOYMENTS);
      await runAsUser(user, () => container.resolve(DeploymentSettingRepository).upsertName({ userId: user.id, dseq: sought, name: "needle" }));

      const response = await app.request("/v1/deployments?state=closed&search=needle", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as ListResult;
      expect(result.data.deployments.map(item => item.deployment.id.dseq)).toEqual([sought]);
    });

    type ListResult = {
      data: {
        deployments: (DeploymentInfo & { leases: Record<string, unknown>[]; name: string | null })[];
        pagination: { total: number | null; skip: number; limit: number; hasMore: boolean };
      };
    };

    async function setupArchive() {
      const address = createAkashAddress();
      const { userApiKeySecret, user } = await mockPersistedUser({ address });
      const chainRequests: string[] = [];
      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .persist()
        .get(/.*/)
        .reply(503, function recordChainRequest(uri) {
          chainRequests.push(uri);
          return { code: 14, message: "unavailable" };
        });

      return { userApiKeySecret, user, address, chainRequests };
    }

    async function seedClosedDeployments(owner: string, count: number) {
      const firstDseq = faker.number.int({ min: 1_000_000, max: 9_000_000 });
      const deployments = [];
      for (let index = 0; index < count; index++) {
        deployments.push(await createDeployment({ owner, dseq: String(firstDseq + index), closedHeight: 5_000_000 }));
      }

      return deployments;
    }

    it("returns each listed deployment's resource groups", async () => {
      const { userApiKeySecret, wallets } = await mockPersistedUser();
      const address = wallets[0].address!;
      const dseq = faker.string.numeric({ length: 8, allowLeadingZeros: false });
      const groups = [createDeploymentInfoGroupSeed({ owner: address, dseq })];
      const deployments = [createDeploymentInfoSeed({ owner: address, dseq, groups })];

      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .persist()
        .get(/\/akash\/market\/v1beta5\/leases\/list\?.*/)
        .reply(200, { leases: [], pagination: { next_key: null, total: "0" } });
      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .persist()
        .get(/\/akash\/deployment\/v1beta4\/deployments\/list\?.*/)
        .reply(200, { deployments, pagination: { total: "1", next_key: null } });

      const response = await app.request("/v1/deployments", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: { deployments: { groups: unknown }[] } };
      expect(result.data.deployments[0].groups).toEqual(groups);
    });

    it("returns what the console holds about each listed deployment", async () => {
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      const deployments = setupDeploymentListMock(wallets, 1);
      const dseq = (deployments as DeploymentInfo[])[0].deployment.id.dseq;
      const deploymentSettingRepository = container.resolve(DeploymentSettingRepository);
      await runAsUser(user, async () => {
        await deploymentSettingRepository.create({ userId: user.id, dseq, runtimeLimitHours: 5 });
        await deploymentSettingRepository.upsertName({ userId: user.id, dseq, name: "web" });
      });

      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .persist()
        .get(/\/akash\/deployment\/v1beta4\/deployments\/list\?.*/)
        .reply(200, { deployments, pagination: { total: "1", next_key: null } });

      const response = await app.request("/v1/deployments", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: { deployments: { name: string | null; settings: unknown }[] } };
      expect(result.data.deployments[0].settings).toEqual({
        name: "web",
        runtimeLimitHours: 5,
        runtimeEndsAt: null,
        closed: false
      });
      expect(result.data.deployments[0].name).toBe("web");
    });

    it("returns no settings for a listed deployment the console holds no row for", async () => {
      const { userApiKeySecret, wallets } = await mockPersistedUser();
      const deployments = setupDeploymentListMock(wallets, 1);

      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .persist()
        .get(/\/akash\/deployment\/v1beta4\/deployments\/list\?.*/)
        .reply(200, { deployments, pagination: { total: "1", next_key: null } });

      const response = await app.request("/v1/deployments", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: { deployments: { settings: unknown }[] } };
      expect(result.data.deployments[0].settings).toBeNull();
    });

    it("hands back none of the settings another user holds for the same dseq", async () => {
      const owner = await mockPersistedUser();
      const reader = await mockPersistedUser();
      const deployments = setupDeploymentListMock(reader.wallets, 1);
      const dseq = (deployments as DeploymentInfo[])[0].deployment.id.dseq;
      await runAsUser(owner.user, () =>
        container.resolve(DeploymentSettingRepository).upsertDefinition({
          userId: owner.user.id,
          dseq,
          sdl: "version: '2.0'",
          manifestVersion: "BAUG",
          name: "someone else's"
        })
      );

      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .persist()
        .get(/\/akash\/deployment\/v1beta4\/deployments\/list\?.*/)
        .reply(200, { deployments, pagination: { total: "1", next_key: null } });

      const response = await app.request("/v1/deployments", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": reader.userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const body = await response.json();
      expect((body as { data: { deployments: { settings: unknown }[] } }).data.deployments[0].settings).toBeNull();
      expect(JSON.stringify(body)).not.toContain("someone else's");
    });

    it("keeps only the deployments whose console name matches the search", async () => {
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      const deployments = setupDeploymentListMock(wallets, 2);
      const [matching, other] = (deployments as DeploymentInfo[]).map(({ deployment }) => deployment.id.dseq);
      const deploymentSettingRepository = container.resolve(DeploymentSettingRepository);
      await runAsUser(user, async () => {
        await deploymentSettingRepository.upsertDefinition({
          userId: user.id,
          dseq: matching,
          sdl: "version: '2.0'",
          manifestVersion: "BAUG",
          name: "my-web-app"
        });
        await deploymentSettingRepository.upsertDefinition({ userId: user.id, dseq: other, sdl: "version: '2.0'", manifestVersion: "BAUG", name: "database" });
      });

      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .persist()
        .get(/\/akash\/deployment\/v1beta4\/deployments\/list\?.*/)
        .reply(200, { deployments, pagination: { total: "2", next_key: null } });

      const response = await app.request("/v1/deployments?search=WEB", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: { deployments: { deployment: { id: { dseq: string } } }[]; pagination: { total: number } } };
      expect(result.data.deployments.map(item => item.deployment.id.dseq)).toEqual([matching]);
      expect(result.data.pagination.total).toBe(1);
    });

    it("keeps the deployments whose dseq matches the search", async () => {
      const { userApiKeySecret, wallets } = await mockPersistedUser();
      const deployments = setupDeploymentListMock(wallets, 2);
      const [first] = (deployments as DeploymentInfo[]).map(({ deployment }) => deployment.id.dseq);

      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .persist()
        .get(/\/akash\/deployment\/v1beta4\/deployments\/list\?.*/)
        .reply(200, { deployments, pagination: { total: "2", next_key: null } });

      const response = await app.request(`/v1/deployments?search=${first}`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: { deployments: { deployment: { id: { dseq: string } } }[] } };
      expect(result.data.deployments.map(item => item.deployment.id.dseq)).toEqual([first]);
    });

    it("searches every page the chain holds, not just the first", async () => {
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      const deployments = setupDeploymentListMock(wallets, 2);
      const [, onSecondPage] = (deployments as DeploymentInfo[]).map(({ deployment }) => deployment.id.dseq);
      await runAsUser(user, () =>
        container
          .resolve(DeploymentSettingRepository)
          .upsertDefinition({ userId: user.id, dseq: onSecondPage, sdl: "version: '2.0'", manifestVersion: "BAUG", name: "web" })
      );

      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .get(/\/akash\/deployment\/v1beta4\/deployments\/list\?.*/)
        .reply(200, { deployments: deployments.slice(0, 1), pagination: { total: "1", next_key: "second" } })
        .get(/\/akash\/deployment\/v1beta4\/deployments\/list\?.*pagination\.key=second.*/)
        .reply(200, { deployments: deployments.slice(1), pagination: { total: "1", next_key: null } });

      const response = await app.request("/v1/deployments?search=web", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: { deployments: { deployment: { id: { dseq: string } } }[] } };
      expect(result.data.deployments.map(item => item.deployment.id.dseq)).toEqual([onSecondPage]);
    });

    it("pages the matches rather than the state, and counts them", async () => {
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      const deployments = setupDeploymentListMock(wallets, 3);
      const dseqs = (deployments as DeploymentInfo[]).map(({ deployment }) => deployment.id.dseq);
      const deploymentSettingRepository = container.resolve(DeploymentSettingRepository);
      await runAsUser(user, async () => {
        for (const dseq of dseqs) {
          await deploymentSettingRepository.upsertDefinition({ userId: user.id, dseq, sdl: "version: '2.0'", manifestVersion: "BAUG", name: `web-${dseq}` });
        }
      });

      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .persist()
        .get(/\/akash\/deployment\/v1beta4\/deployments\/list\?.*/)
        .reply(200, { deployments, pagination: { total: "3", next_key: null } });

      const response = await app.request("/v1/deployments?search=web&skip=1&limit=1", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as {
        data: { deployments: { deployment: { id: { dseq: string } } }[]; pagination: { total: number; hasMore: boolean } };
      };
      expect(result.data.deployments.map(item => item.deployment.id.dseq)).toEqual([dseqs[1]]);
      expect(result.data.pagination).toMatchObject({ total: 3, hasMore: true });
    });

    it("treats a search of nothing but spaces as no search at all", async () => {
      const { userApiKeySecret, wallets } = await mockPersistedUser();
      const deployments = setupDeploymentListMock(wallets, 2);

      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .persist()
        .get(/\/akash\/deployment\/v1beta4\/deployments\/list\?.*/)
        .reply(200, { deployments, pagination: { total: "2", next_key: null } });

      const response = await app.request("/v1/deployments?search=%20%20", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: { deployments: unknown[] } };
      expect(result.data.deployments).toHaveLength(2);
    });

    it("returns 400 for a search longer than a deployment name may be", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await app.request(`/v1/deployments?search=${"a".repeat(MAX_DEPLOYMENT_NAME_LENGTH + 1)}`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
    });

    it("returns 400 for a state the chain does not hold deployments in", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await app.request("/v1/deployments?state=paused", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
    });

    it("returns 400 for a page larger than the cap", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await app.request(`/v1/deployments?limit=${deploymentListMaxLimit + 1}`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
    });

    it("returns 400 if skip is negative", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await app.request("/v1/deployments?skip=-1&limit=10", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
    });

    it("returns 400 if limit is less than 1", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await app.request("/v1/deployments?skip=0&limit=0", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
    });

    it("filters deployments by status", async () => {
      const { userApiKeySecret, wallets } = await mockPersistedUser();
      const deployments = setupDeploymentListMock(wallets, 1, "active");

      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .persist()
        .get(/\/akash\/deployment\/v1beta4\/deployments\/list\?.*/)
        .reply(200, {
          deployments,
          pagination: {
            total: deployments.length,
            next_key: null
          }
        });

      const response = await app.request("/v1/deployments?status=active", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: { deployments: unknown[] } };
      expect(result.data.deployments).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            deployment: expect.objectContaining({
              state: "active"
            })
          })
        ])
      );
    });

    it("returns 401 for an unauthenticated request", async () => {
      const response = await app.request("/v1/deployments", {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json" })
      });

      expect(response.status).toBe(401);
    });
  });

  describe("POST /v1/deployments", () => {
    it("creates a deployment", async () => {
      const { userApiKeySecret } = await mockPersistedUser();
      const yml = fs.readFileSync(path.resolve(__dirname, "../mocks/hello-world-sdl.yml"), "utf8");

      const response = await app.request("/v1/deployments", {
        method: "POST",
        body: JSON.stringify({
          data: {
            sdl: yml
          }
        }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(201);
      const result = (await response.json()) as { data: unknown };
      expect(result.data).toEqual({
        dseq: expect.any(String),
        manifest: expect.any(String),
        signTx: {
          code: 200,
          transactionHash: expect.any(String),
          hash: expect.any(String),
          rawLog: expect.any(String)
        }
      });
    });

    it("schedules a check of which providers bid on a gpu deployment created from a Console session", async () => {
      const { user, wallets } = await mockPersistedUser({ isTrialing: false });
      const token = faker.string.alphanumeric(40);
      vi.spyOn(container.resolve(UserAuthTokenService), "getValidUserId").mockImplementation(async header =>
        header.replace(/^Bearer +/i, "") === token ? user.userId! : null
      );

      const response = await createGpuDeployment({ authorization: `Bearer ${token}` });

      expect(response.status).toBe(201);
      const { data } = (await response.json()) as { data: { dseq: string } };
      expect(await findJobRows(ScreenUserGpuDeployment[JOB_NAME], { singletonKey: screenUserGpuDeploymentKeyFor(wallets[0].address!, data.dseq) })).toEqual([
        expect.objectContaining({ state: "created", data: { owner: wallets[0].address, dseq: data.dseq, version: 1 } })
      ]);
    });

    it("schedules no bid check for a gpu deployment created with an api key", async () => {
      const { userApiKeySecret, wallets } = await mockPersistedUser({ isTrialing: false });

      const response = await createGpuDeployment({ "x-api-key": userApiKeySecret });

      expect(response.status).toBe(201);
      const { data } = (await response.json()) as { data: { dseq: string } };
      expect(await findJobRows(ScreenUserGpuDeployment[JOB_NAME], { singletonKey: screenUserGpuDeploymentKeyFor(wallets[0].address!, data.dseq) })).toEqual([]);
    });

    it("records nothing for a create the signer refuses", async () => {
      const { user, userApiKeySecret } = await mockPersistedUser();
      const yml = fs.readFileSync(path.resolve(__dirname, "../mocks/hello-world-sdl.yml"), "utf8");
      vi.mocked(signerService.assertCanBroadcast).mockRejectedValue(
        createError(402, "Not enough balance to cover the deployment deposit.", { headers: { "Retry-After": "300" } })
      );

      const response = await app.request("/v1/deployments", {
        method: "POST",
        body: JSON.stringify({ data: { sdl: yml } }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(402);
      expect(await container.resolve(DeploymentSettingRepository).findOneBy({ userId: user.id })).toBeUndefined();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("records the create in the caller's activity feed", async () => {
      const { user, userApiKeySecret } = await mockPersistedUser();

      const response = await postDeployment(userApiKeySecret, {});
      const { data } = (await response.json()) as { data: { dseq: string } };

      expect(response.status).toBe(201);
      expect(await activityRepository.find({ userId: user.id })).toEqual([
        expect.objectContaining({ type: "deployment_create", status: "succeeded", meta: { dseq: data.dseq }, seenAt: null })
      ]);
    });

    it("records a create whose outcome is undecided as pending under its hash, with a check queued to settle it", async () => {
      const { user, userApiKeySecret } = await mockPersistedUser();
      vi.mocked(signerService.executeDecodedTxByUserWallet).mockRejectedValueOnce(new TxOutcomeUnknownError("ABCDEF"));

      const response = await postDeployment(userApiKeySecret, {});

      expect(response.status).toBe(504);
      const [activity] = await activityRepository.find({ userId: user.id });
      expect(activity).toMatchObject({ type: "deployment_create", status: "pending", meta: { txHash: "ABCDEF" } });
      expect(await findJobRows(ReconcileDeploymentCreate[JOB_NAME], { data: { activityId: activity.id } })).toEqual([
        expect.objectContaining({ state: "created", data: expect.objectContaining({ userId: user.id, dseq: activity.meta.dseq, activityId: activity.id }) })
      ]);
    });

    it("queues the create and answers 202 with the new deployment and the activity to follow when asked to create in the background", async () => {
      const { user, userApiKeySecret, wallets } = await mockPersistedUser();

      const response = await createInBackground(userApiKeySecret);
      const { data } = (await response.json()) as CreateDeploymentAcceptedResponse;

      expect(response.status).toBe(202);
      expect(data).toEqual({ dseq: expect.any(String), manifest: expect.any(String), activityId: expect.any(String) });
      expect(await activityRepository.findById(data.activityId)).toMatchObject({
        userId: user.id,
        type: "deployment_create",
        status: "pending",
        meta: { dseq: data.dseq }
      });
      expect(await findJobRows(CreateDeployment[JOB_NAME], { singletonKey: createDeploymentKeyFor({ walletId: wallets[0].id, dseq: data.dseq }) })).toEqual([
        expect.objectContaining({
          state: "created",
          data: expect.objectContaining({ userId: user.id, walletId: wallets[0].id, dseq: data.dseq, activityId: data.activityId })
        })
      ]);
      expect(await findJobRows(ReconcileDeploymentCreate[JOB_NAME], { data: { activityId: data.activityId } })).toEqual([
        expect.objectContaining({ state: "created", data: expect.objectContaining({ createJobId: expect.any(String) }) })
      ]);
      expect(await container.resolve(DeploymentSettingRepository).findOneBy({ userId: user.id, dseq: data.dseq })).toBeDefined();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("has Console pick the provider of a one-click deploy made from a Console session once it is created", async () => {
      const { user, wallets } = await mockPersistedUser();
      const token = faker.string.alphanumeric(40);
      vi.spyOn(container.resolve(UserAuthTokenService), "getValidUserId").mockImplementation(async header =>
        header.replace(/^Bearer +/i, "") === token ? user.userId! : null
      );

      const response = await createOneClickInBackground({ authorization: `Bearer ${token}` });
      const { data } = (await response.json()) as CreateDeploymentAcceptedResponse;

      expect(response.status).toBe(202);
      expect(data).toEqual({ dseq: expect.any(String), manifest: expect.any(String), activityId: expect.any(String), autoLease: true });
      expect(await findJobRows(CreateDeployment[JOB_NAME], { singletonKey: createDeploymentKeyFor({ walletId: wallets[0].id, dseq: data.dseq }) })).toEqual([
        expect.objectContaining({ data: expect.objectContaining({ autoLease: true }) })
      ]);
    });

    it("leaves the provider of a background create made with an api key to its caller, even when asked to pick it", async () => {
      const { userApiKeySecret, wallets } = await mockPersistedUser();

      const response = await createOneClickInBackground({ "x-api-key": userApiKeySecret });
      const { data } = (await response.json()) as CreateDeploymentAcceptedResponse;

      expect(response.status).toBe(202);
      expect(data).not.toHaveProperty("autoLease");
      const [job] = await findJobRows(CreateDeployment[JOB_NAME], { singletonKey: createDeploymentKeyFor({ walletId: wallets[0].id, dseq: data.dseq }) });
      expect(job.data).not.toHaveProperty("autoLease");
    });

    it("records the background create as succeeded once its job has run", async () => {
      const { user, userApiKeySecret, wallets } = await mockPersistedUser();
      const { data } = (await (await createInBackground(userApiKeySecret)).json()) as CreateDeploymentAcceptedResponse;
      const [job] = await findJobRows<JobPayload<CreateDeployment>>(CreateDeployment[JOB_NAME], {
        singletonKey: createDeploymentKeyFor({ walletId: wallets[0].id, dseq: data.dseq })
      });

      await runAsWorker(container.resolve(CreateDeploymentHandler), job);

      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledWith(
        expect.objectContaining({ id: wallets[0].id }),
        [expect.objectContaining({ typeUrl: "/akash.deployment.v1beta4.MsgCreateDeployment" })],
        expect.objectContaining({ actingUserId: user.id })
      );
      expect(await activityRepository.findById(data.activityId)).toMatchObject({ status: "succeeded", meta: { dseq: data.dseq } });
    });

    it("refuses a background create on the request itself, recording and queueing nothing", async () => {
      const { user, userApiKeySecret, wallets } = await mockPersistedUser();
      vi.mocked(signerService.assertCanBroadcast).mockRejectedValue(createError(402, "Not enough balance to cover the deployment deposit."));

      const response = await createInBackground(userApiKeySecret);

      expect(response.status).toBe(402);
      expect(await activityRepository.find({ userId: user.id })).toEqual([]);
      expect(await findJobRows(CreateDeployment[JOB_NAME], { singletonKeyLike: `createDeployment.${wallets[0].id}.%` })).toEqual([]);
      expect(await container.resolve(DeploymentSettingRepository).findOneBy({ userId: user.id })).toBeUndefined();
    });

    it("returns 400 for an async value other than true or false", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await app.request("/v1/deployments?async=yes", {
        method: "POST",
        body: JSON.stringify({ data: { sdl: HELLO_WORLD_SDL } }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
    });

    it("returns 401 for an unauthenticated request", async () => {
      const response = await app.request("/v1/deployments", {
        method: "POST",
        body: JSON.stringify({
          data: {
            sdl: ""
          }
        }),
        headers: new Headers({ "Content-Type": "application/json" })
      });

      expect(response.status).toBe(401);
    });

    it("returns 400 for an SDL invalid in a meaningful way", async () => {
      const { userApiKeySecret } = await mockPersistedUser();
      const yml = fs.readFileSync(path.resolve(__dirname, "../mocks/invalid-sdl.yml"), "utf8");

      const response = await app.request("/v1/deployments", {
        method: "POST",
        body: JSON.stringify({
          data: {
            sdl: yml
          }
        }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
      const result = (await response.json()) as { message: string };
      expect(result.message).toContain("Invalid SDL");
    });

    it("returns 400 if the SDL sent is invalid", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await app.request("/v1/deployments", {
        method: "POST",
        body: JSON.stringify({
          data: {
            sdl: "invalid-sdl"
          }
        }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
      const result = (await response.json()) as { message: string };
      expect(result.message).toContain("Invalid SDL");
    });

    it("returns 400 for an SDL holding more than one YAML document", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await app.request("/v1/deployments", {
        method: "POST",
        body: JSON.stringify({ data: { sdl: `${HELLO_WORLD_SDL}\n---\n${HELLO_WORLD_SDL}` } }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ message: "SDL is not valid YAML" });
    });

    it("returns 400 naming the value when the SDL gives a memory size without a unit", async () => {
      const { userApiKeySecret } = await mockPersistedUser();
      const yml = fs.readFileSync(path.resolve(__dirname, "../mocks/hello-world-sdl.yml"), "utf8").replace("size: 512Mi", 'size: "1073741824"');

      const response = await app.request("/v1/deployments", {
        method: "POST",
        body: JSON.stringify({
          data: {
            sdl: yml
          }
        }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
      const result = (await response.json()) as { message: string };
      expect(result.message).toBe('Invalid SDL: memory or storage size "1073741824" must be a number with a unit, such as 512Mi or 1Gi');
    });

    it("returns 400 naming the value, recording and broadcasting nothing, when the SDL gives a storage size without a unit", async () => {
      const { user, userApiKeySecret } = await mockPersistedUser();

      const response = await app.request("/v1/deployments", {
        method: "POST",
        body: JSON.stringify({ data: { sdl: HELLO_WORLD_SDL.replace("- size: 512Mi", '- size: "1073741824"') } }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        message: 'Invalid SDL: memory or storage size "1073741824" must be a number with a unit, such as 512Mi or 1Gi'
      });
      expect(await container.resolve(DeploymentSettingRepository).findOneBy({ userId: user.id })).toBeUndefined();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("returns 400 rather than failing, recording and broadcasting nothing, when the SDL deploys a service it does not declare", async () => {
      const { user, userApiKeySecret } = await mockPersistedUser();

      const response = await app.request("/v1/deployments", {
        method: "POST",
        body: JSON.stringify({ data: { sdl: `${HELLO_WORLD_SDL}  ghost:\n    dcloud:\n      profile: web\n      count: 1\n` } }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "bad_request", message: expect.stringMatching(/^Invalid SDL: \S/) });
      expect(await container.resolve(DeploymentSettingRepository).findOneBy({ userId: user.id })).toBeUndefined();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("still creates a deployment for a client that sends the removed deposit field", async () => {
      const { userApiKeySecret } = await mockPersistedUser();
      const yml = fs.readFileSync(path.resolve(__dirname, "../mocks/hello-world-sdl.yml"), "utf8");

      const response = await app.request("/v1/deployments", {
        method: "POST",
        body: JSON.stringify({
          data: {
            sdl: yml,
            deposit: 5.5
          }
        }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(201);
    });

    it("persists the runtime limit when one is requested", async () => {
      const { userApiKeySecret, user } = await mockPersistedUser();
      const yml = fs.readFileSync(path.resolve(__dirname, "../mocks/hello-world-sdl.yml"), "utf8");

      const response = await app.request("/v1/deployments", {
        method: "POST",
        body: JSON.stringify({
          data: {
            sdl: yml,
            runtimeLimitHours: 6
          }
        }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(201);
      const result = (await response.json()) as { data: { dseq: string } };

      const setting = await container.resolve(DeploymentSettingRepository).findOneBy({ userId: user.id, dseq: result.data.dseq });
      expect(setting).toMatchObject({ autoTopUpEnabled: true, runtimeLimitHours: 6, runtimeEndsAt: null });
    });

    it("records the sdl it was given", async () => {
      const { setting } = await createDeploymentWithSecrets();

      expect(setting?.sdl).toContain("ghcr.io/akash-network/hello-akash-world");
    });

    it("records an sdl naming every env variable the submitted one declared", async () => {
      const { setting } = await createDeploymentWithSecrets();

      expect(setting?.sdl).toContain("API_TOKEN=");
      expect(setting?.sdl).toContain("DATABASE_URL=");
      expect(setting?.sdl).toContain("INHERITED_FROM_HOST");
    });

    it("records an sdl carrying none of the submitted env values, referencing a sealed one in each place", async () => {
      const { setting } = await createDeploymentWithSecrets();

      expect(setting?.sdl).not.toContain("PLACEHOLDER_API_TOKEN");
      expect(setting?.sdl).not.toContain("PLACEHOLDER_DB_PASSWORD");
      expect(setting?.sdl).not.toContain("db.example.test");
      expect(setting?.sdl).toContain("API_TOKEN=ac-secret://s0_e0");
      expect(setting?.sdl).toContain("DATABASE_URL=ac-secret://s0_e1");
      expect(setting?.sealedSecrets).toEqual(expect.any(String));
    });

    it("records an sdl referencing both halves of the submitted registry credentials and carrying neither", async () => {
      const { setting } = await createDeploymentWithSecrets();

      expect(setting?.sdl).not.toContain("PLACEHOLDER_REGISTRY_USERNAME");
      expect(setting?.sdl).not.toContain("PLACEHOLDER_REGISTRY_PASSWORD");
      expect(setting?.sdl).toContain("username: ac-secret://s0_c_username");
      expect(setting?.sdl).toContain("password: ac-secret://s0_c_password");
    });

    it("records an sdl keeping the registry host and email, which carry no secret", async () => {
      const { setting } = await createDeploymentWithSecrets();

      expect(setting?.sdl).toContain("host: registry.example.test");
      expect(setting?.sdl).toContain("email: placeholder@example.test");
    });

    it("records an sdl that is still a deployable SDL", async () => {
      const { setting } = await createDeploymentWithSecrets();

      expect((await container.resolve(SdlService).generateManifest(setting?.sdl ?? "")).ok).toBe(true);
    });

    it("records the manifest version it commits on chain", async () => {
      const { setting } = await createDeploymentWithSecrets();

      expect(setting?.manifestVersion).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
      expect(Buffer.from(setting?.manifestVersion ?? "", "base64")).toHaveLength(32);
    });

    it("returns 400 for a non-integer runtime limit", async () => {
      const { userApiKeySecret } = await mockPersistedUser();
      const yml = fs.readFileSync(path.resolve(__dirname, "../mocks/hello-world-sdl.yml"), "utf8");

      const response = await app.request("/v1/deployments", {
        method: "POST",
        body: JSON.stringify({
          data: {
            sdl: yml,
            runtimeLimitHours: 1.5
          }
        }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
    });

    it("returns 400 for a runtime limit above the 48 hour cap", async () => {
      const { userApiKeySecret } = await mockPersistedUser();
      const yml = fs.readFileSync(path.resolve(__dirname, "../mocks/hello-world-sdl.yml"), "utf8");

      const response = await app.request("/v1/deployments", {
        method: "POST",
        body: JSON.stringify({
          data: {
            sdl: yml,
            runtimeLimitHours: 49
          }
        }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
    });

    it.each([0, -1])("returns 400 for a runtime limit of %s hours", async runtimeLimitHours => {
      const { userApiKeySecret } = await mockPersistedUser();
      const yml = fs.readFileSync(path.resolve(__dirname, "../mocks/hello-world-sdl.yml"), "utf8");

      const response = await app.request("/v1/deployments", {
        method: "POST",
        body: JSON.stringify({
          data: {
            sdl: yml,
            runtimeLimitHours
          }
        }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
    });

    it("returns 400 for an sdl too large to store", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await postOversizedDeployment(userApiKeySecret);

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "Error", code: "bad_request", type: "client_error" });
    });

    it("returns 400 for an sdl whose anchors expand it past the largest submittable sdl", async () => {
      const { userApiKeySecret } = await mockPersistedUser();
      const sharedEnv = Array.from({ length: 300 }, (_, index) => `      - KEY_${index}=value`).join("\n");
      const aliasingServices = Array.from(
        { length: 299 },
        (_, index) => `  s${index}:\n    image: ghcr.io/akash-network/hello-akash-world:2.1.0\n    env: *shared`
      ).join("\n");
      const sdl = HELLO_WORLD_SDL.replace("    expose:", `    env: &shared\n${sharedEnv}\n    expose:`).replace("profiles:", `${aliasingServices}\nprofiles:`);

      const response = await app.request("/v1/deployments", {
        method: "POST",
        body: JSON.stringify({ data: { sdl } }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ message: expect.stringContaining("SDL is too large") });
    });

    it("says nothing about the sdl in the 400 it returns", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await postOversizedDeployment(userApiKeySecret);

      expect(await response.text()).not.toContain(OVERSIZED_FILLER);
    });

    it("records nothing and broadcasts nothing for an sdl too large to store", async () => {
      const { userApiKeySecret, user } = await mockPersistedUser();

      await postOversizedDeployment(userApiKeySecret);

      expect(await container.resolve(DeploymentSettingRepository).findOneBy({ userId: user.id })).toBeUndefined();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("returns 400 naming the offending value for an unrecognized ac- kind", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await postDeploymentWithEnv(userApiKeySecret, "TOKEN=ac-var://TOKEN");

      expect(response.status).toBe(400);
      const result = (await response.json()) as { message: string };
      expect(result.message).toContain("ac-var://TOKEN");
    });

    it("returns 400 naming a value that merely opens with the reserved prefix", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await postDeploymentWithEnv(userApiKeySecret, "MODE=ac-dc");

      expect(response.status).toBe(400);
      const result = (await response.json()) as { message: string };
      expect(result.message).toContain("ac-dc");
    });

    it("returns 400 naming a reference it holds no value for", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await postDeploymentWithEnv(userApiKeySecret, "TOKEN=ac-secret://TOKEN");

      expect(response.status).toBe(400);
      const result = (await response.json()) as { message: string };
      expect(result.message).toContain("ac-secret://TOKEN");
    });

    it("records nothing and broadcasts nothing for an unrecognized ac- kind", async () => {
      const { userApiKeySecret, user } = await mockPersistedUser();

      await postDeploymentWithEnv(userApiKeySecret, "TOKEN=ac-var://TOKEN");

      expect(await container.resolve(DeploymentSettingRepository).findOneBy({ userId: user.id })).toBeUndefined();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("resolves a kind registered after boot that it would otherwise reject", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const beforeRegistration = await postDeploymentWithEnv(userApiKeySecret, "MODE=ac-probe://MODE");
      container.resolve(SdlReferenceService).register({ kind: "probe", resolve: ({ name }) => `resolved-${name}` });
      const afterRegistration = await postDeploymentWithEnv(userApiKeySecret, "MODE=ac-probe://MODE");

      expect(beforeRegistration.status).toBe(400);
      expect(afterRegistration.status).toBe(201);
    });

    function postDeploymentWithEnv(userApiKeySecret: string, entry: string) {
      const yml = fs.readFileSync(path.resolve(__dirname, "../mocks/hello-world-sdl.yml"), "utf8");

      return app.request("/v1/deployments", {
        method: "POST",
        body: JSON.stringify({ data: { sdl: yml.replace("    expose:", `    env:\n      - "${entry}"\n    expose:`) } }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });
    }

    function postOversizedDeployment(userApiKeySecret: string) {
      const yml = fs.readFileSync(path.resolve(__dirname, "../mocks/hello-world-sdl.yml"), "utf8");
      const args = Array.from({ length: 40 }, () => `      - ${OVERSIZED_FILLER}`).join("\n");

      return app.request("/v1/deployments", {
        method: "POST",
        body: JSON.stringify({ data: { sdl: yml.replace("    expose:", `    args:\n${args}\n    expose:`) } }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });
    }

    it("names a deployment after the single service its sdl declares", async () => {
      expect(await createDeploymentNamed()).toMatchObject({ name: "web" });
    });

    it("names a deployment after every service its sdl declares, joined", async () => {
      expect(await createDeploymentNamed({ sdl: "two-service-sdl.yml" })).toMatchObject({ name: "db+web" });
    });

    it("records the name the request supplied, trimmed, rather than deriving one", async () => {
      expect(await createDeploymentNamed({ sdl: "two-service-sdl.yml", name: "  checkout stack  " })).toMatchObject({ name: "checkout stack" });
    });

    it("records a name of the greatest length a deployment may carry", async () => {
      const name = "n".repeat(MAX_DEPLOYMENT_NAME_LENGTH);

      expect(await createDeploymentNamed({ name })).toMatchObject({ name });
    });

    it("returns 400 for a name of nothing but spaces", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await postDeployment(userApiKeySecret, { name: "   " });

      expect(response.status).toBe(400);
    });

    it("returns 400 for a name longer than a deployment may carry", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await postDeployment(userApiKeySecret, { name: "n".repeat(MAX_DEPLOYMENT_NAME_LENGTH + 1) });

      expect(response.status).toBe(400);
    });

    it("records the gallery template the sdl came from", async () => {
      const { userApiKeySecret, user } = await mockPersistedUser();

      const response = await postDeployment(userApiKeySecret, { templateId: "akash-network-awesome-akash-sdxl" });

      expect(response.status).toBe(201);
      const { data } = (await response.json()) as { data: { dseq: string } };
      expect(await container.resolve(DeploymentSettingRepository).findOneBy({ userId: user.id, dseq: data.dseq })).toMatchObject({
        templateId: "akash-network-awesome-akash-sdxl"
      });
    });

    it("returns 400 for a template id carrying a path separator", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await postDeployment(userApiKeySecret, { templateId: "akash-network/awesome-akash" });

      expect(response.status).toBe(400);
    });

    function postDeployment(userApiKeySecret: string, data: { name?: string; templateId?: string }) {
      const yml = fs.readFileSync(path.resolve(__dirname, "../mocks/hello-world-sdl.yml"), "utf8");

      return app.request("/v1/deployments", {
        method: "POST",
        body: JSON.stringify({ data: { sdl: yml, ...data } }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });
    }

    async function createDeploymentNamed(input: { sdl?: string; name?: string } = {}) {
      const { userApiKeySecret, user } = await mockPersistedUser();
      const yml = fs.readFileSync(path.resolve(__dirname, `../mocks/${input.sdl ?? "hello-world-sdl.yml"}`), "utf8");

      const response = await app.request("/v1/deployments", {
        method: "POST",
        body: JSON.stringify({ data: { sdl: yml, name: input.name } }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(201);
      const result = (await response.json()) as { data: { dseq: string } };

      return await container.resolve(DeploymentSettingRepository).findOneBy({ userId: user.id, dseq: result.data.dseq });
    }

    async function createDeploymentWithSecrets() {
      const { userApiKeySecret, user } = await mockPersistedUser();
      const yml = fs.readFileSync(path.resolve(__dirname, "../mocks/hello-world-sdl-with-secrets.yml"), "utf8");

      const response = await app.request("/v1/deployments", {
        method: "POST",
        body: JSON.stringify({ data: { sdl: yml } }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(201);
      const result = (await response.json()) as { data: { dseq: string } };

      return { setting: await container.resolve(DeploymentSettingRepository).findOneBy({ userId: user.id, dseq: result.data.dseq }) };
    }
  });

  describe("DELETE /v1/deployments/{dseq}", () => {
    it("records the close in the caller's activity feed", async () => {
      const { user, userApiKeySecret, wallets } = await mockPersistedUser();
      const dseq = "1234";
      await setupDeploymentInfoMock(wallets, dseq);
      vi.spyOn(signerService, "executeDecodedTxByUserWallet").mockResolvedValueOnce({
        code: 0,
        hash: "test-hash",
        transactionHash: "test-hash",
        rawLog: "success"
      });

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "DELETE",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      expect(await activityRepository.find({ userId: user.id })).toEqual([
        expect.objectContaining({ type: "deployment_close", status: "succeeded", meta: { dseq }, seenAt: null })
      ]);
    });

    it("queues the close and answers 202 with the activity to follow when asked to close in the background", async () => {
      const { user, userApiKeySecret, wallets } = await mockPersistedUser();
      const dseq = createDseq();
      await setupDeploymentInfoMock(wallets, dseq);
      const broadcast = vi.spyOn(signerService, "executeDecodedTxByUserWallet");

      const response = await closeInBackground(dseq, userApiKeySecret);
      const { data } = (await response.json()) as { data: { activityId: string } };

      expect(response.status).toBe(202);
      expect(await activityRepository.findById(data.activityId)).toMatchObject({
        userId: user.id,
        type: "deployment_close",
        status: "pending",
        meta: { dseq }
      });
      expect(await findJobRows(CloseDeployment[JOB_NAME], { singletonKey: closeDeploymentKeyFor({ userId: user.id, dseq }) })).toEqual([
        expect.objectContaining({ state: "created", data: expect.objectContaining({ userId: user.id, dseq, activityId: data.activityId }) })
      ]);
      expect(broadcast).not.toHaveBeenCalled();
    });

    it("queues a later check on what became of a background close, so its activity settles even if the close job is lost", async () => {
      const { user, userApiKeySecret, wallets } = await mockPersistedUser();
      const dseq = createDseq();
      await setupDeploymentInfoMock(wallets, dseq);

      const response = await closeInBackground(dseq, userApiKeySecret);
      const { data } = (await response.json()) as { data: { activityId: string } };

      const [check] = await findJobRows(ReconcileDeploymentClose[JOB_NAME], { data: { activityId: data.activityId } });
      expect(check).toMatchObject({
        state: "created",
        data: { userId: user.id, owner: wallets[0].address, dseq, activityId: data.activityId, closeJobId: expect.any(String) }
      });
      expect(new Date(check.start_after).getTime()).toBeGreaterThan(Date.now());
    });

    it("answers a second background close of the same deployment with the close already in flight", async () => {
      const { user, userApiKeySecret, wallets } = await mockPersistedUser();
      const dseq = createDseq();
      await setupDeploymentInfoMock(wallets, dseq);

      const first = (await (await closeInBackground(dseq, userApiKeySecret)).json()) as { data: { activityId: string } };
      const second = await closeInBackground(dseq, userApiKeySecret);

      expect(second.status).toBe(202);
      expect(await second.json()).toEqual(first);
      expect(await findJobRows(CloseDeployment[JOB_NAME], { singletonKey: closeDeploymentKeyFor({ userId: user.id, dseq }) })).toHaveLength(1);
    });

    it("answers a second background close with the activity the queued close will settle, even when a later close of the deployment was recorded", async () => {
      const { user, userApiKeySecret, wallets } = await mockPersistedUser();
      const dseq = createDseq();
      await setupDeploymentInfoMock(wallets, dseq);
      const first = (await (await closeInBackground(dseq, userApiKeySecret)).json()) as { data: { activityId: string } };
      await activityRepository.create({
        userId: user.id,
        type: "deployment_close",
        status: "failed",
        meta: { dseq, error: { code: "close_failed", message: "Close failed" } },
        createdAt: new Date(Date.now() + 60_000)
      });

      const second = await closeInBackground(dseq, userApiKeySecret);

      expect(await second.json()).toEqual(first);
    });

    it("groups a background close into the bulk close its request names", async () => {
      const { user, userApiKeySecret, wallets } = await mockPersistedUser();
      const dseq = createDseq();
      const batchId = faker.string.uuid();
      await setupDeploymentInfoMock(wallets, dseq);

      const response = await closeInBackground(dseq, userApiKeySecret, { batchId });
      const { data } = (await response.json()) as { data: { activityId: string } };

      expect(response.status).toBe(202);
      expect(await activityRepository.findById(data.activityId)).toMatchObject({ status: "pending", meta: { dseq, batchId } });
      expect(await findJobRows(CloseDeployment[JOB_NAME], { singletonKey: closeDeploymentKeyFor({ userId: user.id, dseq }) })).toEqual([
        expect.objectContaining({ data: expect.objectContaining({ activityId: data.activityId, batchId }) })
      ]);
    });

    it("groups a close made during the request into the bulk close its request names", async () => {
      const { user, userApiKeySecret, wallets } = await mockPersistedUser();
      const dseq = createDseq();
      const batchId = faker.string.uuid();
      await setupDeploymentInfoMock(wallets, dseq);
      vi.spyOn(signerService, "executeDecodedTxByUserWallet").mockResolvedValueOnce({
        code: 0,
        hash: "test-hash",
        transactionHash: "test-hash",
        rawLog: "success"
      });

      const response = await app.request(`/v1/deployments/${dseq}?batchId=${batchId}`, {
        method: "DELETE",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      expect(await activityRepository.find({ userId: user.id })).toEqual([expect.objectContaining({ status: "succeeded", meta: { dseq, batchId } })]);
    });

    it("refuses a bulk close id that is not a UUID", async () => {
      const { user, userApiKeySecret, wallets } = await mockPersistedUser();
      const dseq = createDseq();
      await setupDeploymentInfoMock(wallets, dseq);

      const response = await closeInBackground(dseq, userApiKeySecret, { batchId: "not-a-uuid" });

      expect(response.status).toBe(400);
      expect(await activityRepository.find({ userId: user.id })).toEqual([]);
    });

    it("refuses a background close on the request itself and queues nothing", async () => {
      const { user, userApiKeySecret, wallets } = await mockPersistedUser();
      const dseq = createDseq();
      await setupDeploymentInfoMock(wallets, dseq);
      vi.mocked(signerService.assertCanBroadcast).mockRejectedValue(createError(402, "Not enough credits to close this deployment"));

      const response = await closeInBackground(dseq, userApiKeySecret);

      expect(response.status).toBe(402);
      expect(await activityRepository.find({ userId: user.id })).toEqual([]);
      expect(await findJobRows(CloseDeployment[JOB_NAME], { singletonKey: closeDeploymentKeyFor({ userId: user.id, dseq }) })).toEqual([]);
    });

    it("settles the background close already queued when the same deployment is closed during a request, so the close has one entry", async () => {
      const { user, userApiKeySecret, wallets } = await mockPersistedUser();
      const dseq = createDseq();
      await setupDeploymentInfoMock(wallets, dseq);
      const queued = (await (await closeInBackground(dseq, userApiKeySecret)).json()) as { data: { activityId: string } };
      await setupDeploymentInfoMock(wallets, dseq);
      vi.spyOn(signerService, "executeDecodedTxByUserWallet").mockResolvedValueOnce({
        code: 0,
        hash: "test-hash",
        transactionHash: "test-hash",
        rawLog: "success"
      });

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "DELETE",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      expect(await activityRepository.find({ userId: user.id })).toEqual([
        expect.objectContaining({ id: queued.data.activityId, type: "deployment_close", status: "succeeded", meta: { dseq } })
      ]);
    });

    it("settles the background close's entry as succeeded when its last attempt gave up just before a close during a request went through", async () => {
      const { user, userApiKeySecret, wallets } = await mockPersistedUser();
      const dseq = createDseq();
      await setupDeploymentInfoMock(wallets, dseq);
      const queued = (await (await closeInBackground(dseq, userApiKeySecret)).json()) as { data: { activityId: string } };
      await activityRepository.updateById(queued.data.activityId, {
        status: "failed",
        meta: { dseq, error: { code: "close_failed", message: "Close failed" } }
      });
      await setupDeploymentInfoMock(wallets, dseq);
      vi.spyOn(signerService, "executeDecodedTxByUserWallet").mockResolvedValueOnce({
        code: 0,
        hash: "test-hash",
        transactionHash: "test-hash",
        rawLog: "success"
      });

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "DELETE",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      expect(await activityRepository.find({ userId: user.id })).toEqual([
        expect.objectContaining({ id: queued.data.activityId, type: "deployment_close", status: "succeeded", meta: { dseq } })
      ]);
    });

    it("adds no entry of its own to a background close of a deployment Console has just closed, so the close shows once", async () => {
      const { user, userApiKeySecret, wallets } = await mockPersistedUser();
      const dseq = createDseq();
      await setupDeploymentInfoMock(wallets, dseq);
      const consolesClose = await activityRepository.create(
        systemClosedActivityOf({ userId: user.id, owner: wallets[0].address!, dseq, reason: "runtime_limit_reached" })
      );

      const response = await closeInBackground(dseq, userApiKeySecret);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ data: { success: true } });
      expect(await activityRepository.find({ userId: user.id })).toEqual([consolesClose]);
      expect(await findJobRows(CloseDeployment[JOB_NAME], { singletonKey: closeDeploymentKeyFor({ userId: user.id, dseq }) })).toEqual([]);
    });

    it("answers a background close of a deployment already closed on chain with success, recording, queueing and broadcasting nothing", async () => {
      const { user, userApiKeySecret, wallets } = await mockPersistedUser();
      const dseq = createDseq();
      await setupDeploymentInfoMock(wallets, dseq, createDeploymentInfoSeed({ owner: wallets[0].address!, dseq, state: "closed" }));
      const broadcast = vi.spyOn(signerService, "executeDecodedTxByUserWallet");

      const response = await closeInBackground(dseq, userApiKeySecret);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ data: { success: true } });
      expect(broadcast).not.toHaveBeenCalled();
      expect(await activityRepository.find({ userId: user.id })).toEqual([]);
      expect(await findJobRows(CloseDeployment[JOB_NAME], { singletonKey: closeDeploymentKeyFor({ userId: user.id, dseq }) })).toEqual([]);
    });

    it("queues a background close of a deployment that shares its dseq with one Console closed for another wallet", async () => {
      const { user, userApiKeySecret, wallets } = await mockPersistedUser();
      const dseq = createDseq();
      await setupDeploymentInfoMock(wallets, dseq);
      const otherWalletsClose = await activityRepository.create(
        systemClosedActivityOf({ userId: user.id, owner: createAkashAddress(), dseq, reason: "runtime_limit_reached" })
      );

      const response = await closeInBackground(dseq, userApiKeySecret);
      const queued = (await response.json()) as { data: { activityId: string } };

      expect(response.status).toBe(202);
      expect(queued.data.activityId).not.toBe(otherWalletsClose.id);
      expect(await activityRepository.findById(queued.data.activityId)).toMatchObject({ status: "pending", initiator: "user", meta: { dseq } });
    });

    it("queues a member's own background close when Console's close of the same deployment sits in another member's feed", async () => {
      const { user, userApiKeySecret, wallets } = await mockPersistedUser();
      const filer = await userRepository.create({ userId: faker.string.uuid() });
      const dseq = createDseq();
      await setupDeploymentInfoMock(wallets, dseq);
      const filersEntry = await activityRepository.create(
        systemClosedActivityOf({ userId: filer.id, owner: wallets[0].address!, dseq, reason: "runtime_limit_reached" })
      );

      const response = await closeInBackground(dseq, userApiKeySecret);
      const queued = (await response.json()) as { data: { activityId: string } };

      expect(response.status).toBe(202);
      expect(queued.data.activityId).not.toBe(filersEntry.id);
      expect(await activityRepository.findById(queued.data.activityId)).toMatchObject({ userId: user.id, status: "pending", initiator: "user" });
      expect(await activityRepository.find({ userId: filer.id })).toEqual([filersEntry]);
    });

    it("adds no entry of its own to a close made during the request when Console's close of the deployment is already recorded", async () => {
      const { user, userApiKeySecret, wallets } = await mockPersistedUser();
      const dseq = createDseq();
      await setupDeploymentInfoMock(wallets, dseq);
      const consolesClose = await activityRepository.create(
        systemClosedActivityOf({ userId: user.id, owner: wallets[0].address!, dseq, reason: "trial_ended" })
      );
      vi.spyOn(signerService, "executeDecodedTxByUserWallet").mockResolvedValueOnce({
        code: 0,
        hash: "test-hash",
        transactionHash: "test-hash",
        rawLog: "success"
      });

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "DELETE",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      expect(await activityRepository.find({ userId: user.id })).toEqual([consolesClose]);
    });

    it("follows a close of the deployment still pending under its hash instead of queueing another", async () => {
      const { user, userApiKeySecret, wallets } = await mockPersistedUser();
      const dseq = createDseq();
      await setupDeploymentInfoMock(wallets, dseq);
      const undecided = await activityRepository.create(
        failedCloseActivityOf({ userId: user.id, owner: wallets[0].address!, dseq }, new TxOutcomeUnknownError("ABCDEF"))
      );

      const response = await closeInBackground(dseq, userApiKeySecret);

      expect(response.status).toBe(202);
      expect(await response.json()).toEqual({ data: { activityId: undecided.id } });
      expect(await activityRepository.find({ userId: user.id })).toEqual([undecided]);
      expect(await findJobRows(CloseDeployment[JOB_NAME], { singletonKey: closeDeploymentKeyFor({ userId: user.id, dseq }) })).toEqual([]);
    });

    it("records nothing in the activity feed when the close is refused", async () => {
      const { user, userApiKeySecret, wallets } = await mockPersistedUser();
      const dseq = "1234";
      await setupDeploymentInfoMock(wallets, dseq);
      vi.mocked(signerService.assertCanBroadcast).mockRejectedValue(createError(402, "Not enough credits to close this deployment"));
      const broadcast = vi.spyOn(signerService, "executeDecodedTxByUserWallet");

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "DELETE",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(402);
      expect(broadcast).not.toHaveBeenCalled();
      expect(await activityRepository.find({ userId: user.id })).toEqual([]);
    });

    it("records a close whose outcome is undecided as pending under its hash, with a check queued to settle it", async () => {
      const { user, userApiKeySecret, wallets } = await mockPersistedUser();
      const dseq = createDseq();
      await setupDeploymentInfoMock(wallets, dseq);
      vi.spyOn(signerService, "executeDecodedTxByUserWallet").mockRejectedValueOnce(new TxOutcomeUnknownError("ABCDEF"));

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "DELETE",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(504);
      const [activity] = await activityRepository.find({ userId: user.id });
      expect(activity).toMatchObject({ type: "deployment_close", status: "pending", meta: { dseq, txHash: "ABCDEF" } });
      expect(await findJobRows(ReconcileDeploymentClose[JOB_NAME], { data: { activityId: activity.id } })).toEqual([
        expect.objectContaining({
          state: "created",
          data: expect.objectContaining({ userId: user.id, owner: wallets[0].address, dseq, activityId: activity.id })
        })
      ]);
    });

    it("should close a deployment successfully", async () => {
      const { userApiKeySecret, wallets } = await mockPersistedUser();
      const dseq = "1234";
      await setupDeploymentInfoMock(wallets, dseq);

      const mockTxResult = {
        code: 0,
        hash: "test-hash",
        transactionHash: "test-hash",
        rawLog: "success"
      };

      vi.spyOn(signerService, "executeDecodedTxByUserWallet").mockResolvedValueOnce(mockTxResult);

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "DELETE",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = await response.json();
      expect(result).toEqual({
        data: {
          success: true
        }
      });
    });

    it("should return 404 if deployment does not exist", async () => {
      const { userApiKeySecret } = await mockPersistedUser();
      const dseq = "1234";

      vi.spyOn(deploymentReaderService, "findByWalletAndDseqWithoutProviderStatus").mockRejectedValueOnce(new NotFound("Deployment not found"));

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "DELETE",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(404);
      const result = await response.json();
      expect(result).toEqual({
        error: "NotFoundError",
        message: "Deployment not found",
        code: "not_found",
        type: "client_error"
      });
    });

    it("should return 401 for an unauthenticated request", async () => {
      const response = await app.request("/v1/deployments/1234", {
        method: "DELETE",
        headers: new Headers({ "Content-Type": "application/json" })
      });

      expect(response.status).toBe(401);
      const result = await response.json();
      expect(result).toEqual({
        error: "UnauthorizedError",
        message: "Unauthorized",
        code: "unauthorized",
        type: "client_error"
      });
    });

    it("should return 400 for invalid dseq 'undefined'", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await app.request("/v1/deployments/undefined", {
        method: "DELETE",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
      const result = (await response.json()) as { data: { path: string[]; message: string }[] };
      expect(result.data.find(error => error.path.join(".") === "dseq")?.message).toContain("Expected bigint, received string");
    });

    it("should return 400 for invalid dseq with non-numeric characters", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await app.request("/v1/deployments/abc123", {
        method: "DELETE",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
      const result = (await response.json()) as { data: { path: string[]; message: string }[] };
      expect(result.data.find(error => error.path.join(".") === "dseq")?.message).toContain("Expected bigint, received string");
    });

    it("should return 400 for negative dseq", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await app.request("/v1/deployments/-123", {
        method: "DELETE",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
      const result = (await response.json()) as { data: { path: string[]; code: string }[] };
      console.dir(result, { depth: null });
      expect(result.data.find(error => error.path.join(".") === "dseq")?.code).toBe("too_small");
    });
  });

  describe("POST /v1/deposit-deployment", () => {
    it("answers 410 pointing at automatic funding and signs nothing", async () => {
      const { userApiKeySecret } = await mockPersistedUser();
      const executeTx = vi.spyOn(signerService, "executeDerivedDecodedTxByUserId");

      const response = await app.request("/v1/deposit-deployment", {
        method: "POST",
        body: JSON.stringify({ data: { dseq: "1234", deposit: 5 } }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(410);
      expect(await response.json()).toMatchObject({
        code: "deposit_endpoint_removed",
        message: expect.stringContaining("funds every deployment automatically")
      });
      expect(executeTx).not.toHaveBeenCalled();
    });

    it("is left out of the document callers read", async () => {
      const response = await app.request("/v1/doc?scope=console");
      const document = (await response.json()) as { paths: Record<string, unknown> };

      expect(document.paths).not.toHaveProperty("/v1/deposit-deployment");
    });
  });

  describe("PUT /v1/deployments/{dseq}", () => {
    it("announces itself as deprecated in the document callers read", async () => {
      const response = await app.request("/v1/doc?scope=console");
      const document = (await response.json()) as { paths: Record<string, Record<string, { deprecated?: boolean; description?: string }>> };

      expect(response.status).toBe(200);
      const put = document.paths["/v1/deployments/{dseq}"].put;
      expect(put.deprecated).toBe(true);
      expect(put.description).toContain("re-supplying every other value");
    });

    it("should update a deployment successfully", async () => {
      const { userApiKeySecret, wallets } = await mockPersistedUser();
      const dseq = "1234";
      await setupDeploymentInfoMock(wallets, dseq);

      const mockTxResult = {
        code: 0,
        hash: "test-hash",
        transactionHash: "test-hash",
        rawLog: "success"
      };

      vi.spyOn(signerService, "executeDecodedTxByUserWallet").mockResolvedValueOnce(mockTxResult);

      const yml = fs.readFileSync(path.resolve(__dirname, "../mocks/hello-world-sdl.yml"), "utf8");

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "PUT",
        body: JSON.stringify({
          data: {
            sdl: yml
          }
        }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { data: unknown };
      expect(result.data).toEqual({
        deployment: expect.any(Object),
        escrow_account: expect.any(Object),
        leases: expect.arrayContaining([expect.any(Object)])
      });
    });

    it("refuses an sdl that changes the deployment's resources, recording and broadcasting nothing", async () => {
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      const dseq = "1234";
      await setupDeploymentInfoMock(wallets, dseq);
      const deploymentSettingRepository = container.resolve(DeploymentSettingRepository);
      await runAsUser(user, () => deploymentSettingRepository.upsertDefinition({ userId: user.id, dseq, sdl: HELLO_WORLD_SDL, manifestVersion: "BAUG" }));
      const broadcast = vi.spyOn(signerService, "executeDecodedTxByUserWallet");

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "PUT",
        body: JSON.stringify({ data: { sdl: HELLO_WORLD_SDL.replace("units: 0.5", "units: 1") } }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ code: "deployment_resources_changed", message: expect.stringContaining('group "dcloud"') });
      expect(broadcast).not.toHaveBeenCalled();
      expect(await deploymentSettingRepository.findOneBy({ userId: user.id, dseq })).toMatchObject({ sdl: HELLO_WORLD_SDL, manifestVersion: "BAUG" });
    });

    it("refuses an sdl giving a storage size without a unit, recording, broadcasting and sending nothing", async () => {
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      const dseq = "1234";
      await setupDeploymentInfoMock(wallets, dseq);
      const deploymentSettingRepository = container.resolve(DeploymentSettingRepository);
      await runAsUser(user, () => deploymentSettingRepository.upsertDefinition({ userId: user.id, dseq, sdl: HELLO_WORLD_SDL, manifestVersion: "BAUG" }));

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "PUT",
        body: JSON.stringify({ data: { sdl: HELLO_WORLD_SDL.replace("- size: 512Mi", '- size: "1073741824"') } }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        message: 'Invalid SDL: memory or storage size "1073741824" must be a number with a unit, such as 512Mi or 1Gi'
      });
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(providerService.sendManifest).not.toHaveBeenCalled();
      expect(await deploymentSettingRepository.findOneBy({ userId: user.id, dseq })).toMatchObject({ sdl: HELLO_WORLD_SDL, manifestVersion: "BAUG" });
    });

    it("renames the deployment", async () => {
      const { user, setting } = await update({ recordedName: "web", name: "renamed" });

      expect(setting).toMatchObject({ userId: user.id, name: "renamed" });
    });

    it("names a deployment the console recorded no name for", async () => {
      const { setting } = await update({ name: "renamed" });

      expect(setting).toMatchObject({ name: "renamed" });
    });

    it("leaves the name alone for an update that supplies none", async () => {
      const { setting } = await update({ recordedName: "web" });

      expect(setting).toMatchObject({ name: "web" });
    });

    it("returns 400 for a name of nothing but spaces", async () => {
      const { userApiKeySecret, wallets } = await mockPersistedUser();
      await setupDeploymentInfoMock(wallets, "1234");
      const yml = fs.readFileSync(path.resolve(__dirname, "../mocks/hello-world-sdl.yml"), "utf8");

      const response = await app.request("/v1/deployments/1234", {
        method: "PUT",
        body: JSON.stringify({ data: { sdl: yml, name: "   " } }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
    });

    async function update(input: { recordedName?: string; name?: string }) {
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      const dseq = "1234";
      await setupDeploymentInfoMock(wallets, dseq);
      const yml = fs.readFileSync(path.resolve(__dirname, "../mocks/hello-world-sdl.yml"), "utf8");
      const deploymentSettingRepository = container.resolve(DeploymentSettingRepository);
      await runAsUser(user, () =>
        deploymentSettingRepository.upsertDefinition({ userId: user.id, dseq, sdl: yml, manifestVersion: "BAUG", name: input.recordedName })
      );

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "PUT",
        body: JSON.stringify({ data: { sdl: yml, name: input.name } }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);

      return { user, setting: await deploymentSettingRepository.findOneBy({ userId: user.id, dseq }) };
    }

    it("should return 404 if deployment does not exist", async () => {
      const { userApiKeySecret } = await mockPersistedUser();
      const dseq = "1234";

      vi.spyOn(deploymentReaderService, "findWithGroupSpecsByWalletAndDseq").mockRejectedValueOnce(new NotFound("Deployment not found"));

      const yml = fs.readFileSync(path.resolve(__dirname, "../mocks/hello-world-sdl.yml"), "utf8");

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "PUT",
        body: JSON.stringify({
          data: {
            sdl: yml
          }
        }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(404);
      const result = await response.json();
      expect(result).toEqual({
        error: "NotFoundError",
        message: "Deployment not found",
        code: "not_found",
        type: "client_error"
      });
    });

    it("should return 401 for an unauthenticated request", async () => {
      const response = await app.request("/v1/deployments/1234", {
        method: "PUT",
        body: JSON.stringify({
          data: {
            sdl: "test-sdl"
          }
        }),
        headers: new Headers({ "Content-Type": "application/json" })
      });

      expect(response.status).toBe(401);
      const result = await response.json();
      expect(result).toEqual({
        error: "UnauthorizedError",
        message: "Unauthorized",
        code: "unauthorized",
        type: "client_error"
      });
    });

    it("should return 400 if SDL is invalid", async () => {
      const { userApiKeySecret } = await mockPersistedUser();
      const dseq = "1234";

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "PUT",
        body: JSON.stringify({
          data: {
            sdl: "invalid-sdl"
          }
        }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
      const result = (await response.json()) as { message: string };
      expect(result.message).toContain("Invalid SDL");
    });

    it("replaces the sdl and the manifest version an earlier write recorded", async () => {
      const { userApiKeySecret, user, dseq } = await setupUpdatableDeployment();
      const deploymentSettingRepository = container.resolve(DeploymentSettingRepository);
      await runAsUser(user, () => deploymentSettingRepository.upsertDefinition({ userId: user.id, dseq, sdl: "version: '2.0'", manifestVersion: "AAAA" }));

      const response = await putDeployment({ userApiKeySecret, dseq, sdlMock: "hello-world-sdl.yml" });

      expect(response.status).toBe(200);
      const setting = await deploymentSettingRepository.findOneBy({ userId: user.id, dseq });
      expect(setting?.sdl).toContain("ghcr.io/akash-network/hello-akash-world");
      expect(setting?.manifestVersion).not.toBe("AAAA");
      expect(Buffer.from(setting?.manifestVersion ?? "", "base64")).toHaveLength(32);
    });

    it("records the definition of a deployment updated before it had one", async () => {
      const { userApiKeySecret, user, dseq } = await setupUpdatableDeployment();
      const deploymentSettingRepository = container.resolve(DeploymentSettingRepository);
      expect(await deploymentSettingRepository.findOneBy({ userId: user.id, dseq })).toBeUndefined();

      const response = await putDeployment({ userApiKeySecret, dseq, sdlMock: "hello-world-sdl.yml" });

      expect(response.status).toBe(200);
      expect(await deploymentSettingRepository.findOneBy({ userId: user.id, dseq })).toMatchObject({
        sdl: expect.stringContaining("ghcr.io/akash-network/hello-akash-world"),
        manifestVersion: expect.stringMatching(/^[A-Za-z0-9+/]+={0,2}$/)
      });
    });

    it("records an sdl naming every env variable the submitted one declared", async () => {
      const { setting } = await updateDeploymentWithSecrets();

      expect(setting?.sdl).toContain("API_TOKEN=");
      expect(setting?.sdl).toContain("DATABASE_URL=");
      expect(setting?.sdl).toContain("INHERITED_FROM_HOST");
    });

    it("records an sdl carrying none of the submitted env values, referencing a sealed one in each place", async () => {
      const { setting } = await updateDeploymentWithSecrets();

      expect(setting?.sdl).not.toContain("PLACEHOLDER_API_TOKEN");
      expect(setting?.sdl).not.toContain("PLACEHOLDER_DB_PASSWORD");
      expect(setting?.sdl).not.toContain("db.example.test");
      expect(setting?.sdl).toContain("API_TOKEN=ac-secret://s0_e0");
      expect(setting?.sdl).toContain("DATABASE_URL=ac-secret://s0_e1");
      expect(setting?.sealedSecrets).toEqual(expect.any(String));
    });

    it("records an sdl referencing both halves of the submitted registry credentials and carrying neither", async () => {
      const { setting } = await updateDeploymentWithSecrets();

      expect(setting?.sdl).not.toContain("PLACEHOLDER_REGISTRY_USERNAME");
      expect(setting?.sdl).not.toContain("PLACEHOLDER_REGISTRY_PASSWORD");
      expect(setting?.sdl).toContain("username: ac-secret://s0_c_username");
      expect(setting?.sdl).toContain("password: ac-secret://s0_c_password");
    });

    it("records an sdl keeping the registry host and email, which carry no secret", async () => {
      const { setting } = await updateDeploymentWithSecrets();

      expect(setting?.sdl).toContain("host: registry.example.test");
      expect(setting?.sdl).toContain("email: placeholder@example.test");
    });

    it("stores a token bound to the deployment it updated, opening to every value the sdl carried", async () => {
      const { user, setting } = await updateDeploymentWithSecrets();
      const sdl: SDLInput = yaml.raw(fs.readFileSync(path.resolve(__dirname, "../mocks/hello-world-sdl-with-secrets.yml"), "utf8"));
      const env = Object.fromEntries(
        Object.values(sdl.services)[0].env?.map(e => {
          const index = e.indexOf("=");
          if (index === -1) return [e, ""];
          return [e.slice(0, index), e.slice(index + 1)];
        }) ?? []
      );

      await expect(openStoredToken(user, setting!.dseq, setting!.sealedSecrets!)).resolves.toEqual({
        s0_e0: "PLACEHOLDER_API_TOKEN",
        s0_e1: env.DATABASE_URL,
        s0_c_username: "PLACEHOLDER_REGISTRY_USERNAME",
        s0_c_password: "PLACEHOLDER_REGISTRY_PASSWORD"
      });
    });

    it("refuses an update that resubmits the sdl it stored, whose references it holds no values for", async () => {
      const { userApiKeySecret, user, dseq } = await setupUpdatableDeployment();
      await putDeployment({ userApiKeySecret, dseq, sdlMock: "hello-world-sdl-with-secrets.yml" });
      const stored = await container.resolve(DeploymentSettingRepository).findOneBy({ userId: user.id, dseq });

      const response = await app.request(`/v1/deployments/${dseq}`, {
        method: "PUT",
        body: JSON.stringify({ data: { sdl: stored?.sdl } }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
      expect(await response.text()).toContain("ac-secret://s0_e0");
    });

    it("records an sdl that is still a deployable SDL", async () => {
      const { setting } = await updateDeploymentWithSecrets();

      expect((await container.resolve(SdlService).generateManifest(setting?.sdl ?? "")).ok).toBe(true);
    });

    it("returns 400 naming the offending value for an unrecognized ac- kind", async () => {
      const { userApiKeySecret, dseq } = await setupUpdatableDeployment();

      const response = await putDeploymentWithEnv({ userApiKeySecret, dseq, entry: "TOKEN=ac-var://TOKEN" });

      expect(response.status).toBe(400);
      const result = (await response.json()) as { message: string };
      expect(result.message).toContain("ac-var://TOKEN");
    });

    it("returns 400 naming a reference it holds no value for", async () => {
      const { userApiKeySecret, dseq } = await setupUpdatableDeployment();

      const response = await putDeploymentWithEnv({ userApiKeySecret, dseq, entry: "TOKEN=ac-secret://TOKEN" });

      expect(response.status).toBe(400);
      const result = (await response.json()) as { message: string };
      expect(result.message).toContain("ac-secret://TOKEN");
    });

    it("returns 400 naming a registry credential reference it holds no value for", async () => {
      const { userApiKeySecret, dseq } = await setupUpdatableDeployment();

      const response = await putDeploymentWithCredentials({ userApiKeySecret, dseq, password: "ac-secret://REG_PASS" });

      expect(response.status).toBe(400);
      const result = (await response.json()) as { message: string };
      expect(result.message).toContain("ac-secret://REG_PASS");
    });

    it("returns 400 for a reserved value in a registry credential", async () => {
      const { userApiKeySecret, dseq } = await setupUpdatableDeployment();

      const response = await putDeploymentWithCredentials({ userApiKeySecret, dseq, password: "ac-dc-forever" });

      expect(response.status).toBe(400);
      const result = (await response.json()) as { message: string };
      expect(result.message).toContain("reserved");
    });

    it("commits the manifest version of the very manifest it sends the providers", async () => {
      const { userApiKeySecret, user, dseq } = await setupUpdatableDeployment();
      const sdlService = container.resolve(SdlService);
      const manifest = await sdlService.generateManifest(fs.readFileSync(path.resolve(__dirname, "../mocks/hello-world-sdl.yml"), "utf8"));
      const { groups } = (manifest as Extract<typeof manifest, { ok: true }>).value;

      await putDeployment({ userApiKeySecret, dseq, sdlMock: "hello-world-sdl.yml" });

      const setting = await container.resolve(DeploymentSettingRepository).findOneBy({ userId: user.id, dseq });
      expect(setting?.manifestVersion).toBe(Buffer.from(await sdlService.generateManifestVersion(groups)).toString("base64"));
      expect(providerService.sendManifest).toHaveBeenCalledWith(expect.objectContaining({ manifest: manifestToSortedJSON(groups) }));
    });

    it("records nothing and sends no manifest for an unrecognized ac- kind", async () => {
      const { userApiKeySecret, user, dseq } = await setupUpdatableDeployment();

      await putDeploymentWithEnv({ userApiKeySecret, dseq, entry: "TOKEN=ac-var://TOKEN" });

      expect(await container.resolve(DeploymentSettingRepository).findOneBy({ userId: user.id, dseq })).toBeUndefined();
      expect(providerService.sendManifest).not.toHaveBeenCalled();
    });

    function putDeploymentWithEnv({ userApiKeySecret, dseq, entry }: { userApiKeySecret: string; dseq: string; entry: string }) {
      const yml = fs.readFileSync(path.resolve(__dirname, "../mocks/hello-world-sdl.yml"), "utf8");

      return app.request(`/v1/deployments/${dseq}`, {
        method: "PUT",
        body: JSON.stringify({ data: { sdl: yml.replace("    expose:", `    env:\n      - "${entry}"\n    expose:`) } }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });
    }

    function putDeploymentWithCredentials({ userApiKeySecret, dseq, password }: { userApiKeySecret: string; dseq: string; password: string }) {
      const yml = fs.readFileSync(path.resolve(__dirname, "../mocks/hello-world-sdl.yml"), "utf8");
      const credentials = [
        "    credentials:",
        "      host: registry.example.test",
        `      username: ${faker.string.alphanumeric(10)}`,
        `      password: ${JSON.stringify(password)}`,
        ""
      ].join("\n");

      return app.request(`/v1/deployments/${dseq}`, {
        method: "PUT",
        body: JSON.stringify({ data: { sdl: yml.replace("    expose:", `${credentials}    expose:`) } }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });
    }

    async function openStoredToken(user: { id: string }, dseq: string, token: string) {
      return await container.resolve(ExecutionContextService).runWithContext(async () => {
        container.resolve(AuthService).currentUser = mock<UserOutput>({ id: user.id });

        return await container.resolve(SdlSecretsService).openStored({ userId: user.id, organizationId: null, dseq, sealedSecrets: token });
      });
    }

    async function setupUpdatableDeployment() {
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      const dseq = "1234";
      await setupDeploymentInfoMock(wallets, dseq);

      return { userApiKeySecret, user, dseq };
    }

    function putDeployment({ userApiKeySecret, dseq, sdlMock }: { userApiKeySecret: string; dseq: string; sdlMock: string }) {
      const yml = fs.readFileSync(path.resolve(__dirname, `../mocks/${sdlMock}`), "utf8");

      return app.request(`/v1/deployments/${dseq}`, {
        method: "PUT",
        body: JSON.stringify({ data: { sdl: yml } }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });
    }

    async function updateDeploymentWithSecrets() {
      const { userApiKeySecret, user, dseq } = await setupUpdatableDeployment();

      const response = await putDeployment({ userApiKeySecret, dseq, sdlMock: "hello-world-sdl-with-secrets.yml" });

      expect(response.status).toBe(200);

      return { user, setting: await container.resolve(DeploymentSettingRepository).findOneBy({ userId: user.id, dseq }) };
    }
  });

  describe("POST /v1/leases", () => {
    it("answers a lease on a closed bid the way the chain would, without signing a transaction for it", async () => {
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      const dseq = "1234";
      const provider = createAkashAddress();
      const closedBid = createBid({ owner: wallets[0].address!, dseq, gseq: 1, oseq: 1, provider });
      closedBid.bid.state = "closed";
      await recordDefinition({ user, dseq, sdl: sdlMock("hello-world-sdl.yml") });
      mockLeaseChain({ wallets, dseq, leaseExists: false, bids: [closedBid] });

      const response = await postLeases({ userApiKeySecret, dseq, manifest: '{"deliberately":"wrong"}', provider });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        message: "Failed to create lease: Cannot create lease: The selected bid is no longer open. Please refresh and select an available bid."
      });
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(providerService.sendManifest).not.toHaveBeenCalled();
    });

    it("sends the provider the manifest it derived, ignoring the one the request carried", async () => {
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      const dseq = "1234";
      const sdl = sdlMock("hello-world-sdl.yml");
      await recordDefinition({ user, dseq, sdl });
      mockLeaseChain({ wallets, dseq });

      const response = await postLeases({ userApiKeySecret, dseq, manifest: '{"deliberately":"wrong"}' });

      expect(response.status).toBe(200);
      expect(providerService.sendManifest).toHaveBeenCalledWith(expect.objectContaining({ manifest: await manifestOf(sdl) }));
      expect(providerService.sendManifest).not.toHaveBeenCalledWith(expect.objectContaining({ manifest: '{"deliberately":"wrong"}' }));
    });

    it("resolves a stored value into the manifest every provider receives", async () => {
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      const dseq = "1234";
      const token = randomUUID();
      await recordDefinition({ user, dseq, sdl: sdlWithEnvEntry("API_TOKEN=ac-secret://API_TOKEN"), secrets: { API_TOKEN: token } });
      mockLeaseChain({ wallets, dseq });

      const response = await postLeases({ userApiKeySecret, dseq, manifest: '{"deliberately":"wrong"}', providers: 2 });

      expect(response.status).toBe(200);
      expect(providerService.sendManifest).toHaveBeenCalledTimes(2);
      const sent = vi.mocked(providerService.sendManifest).mock.calls.map(([options]) => options.manifest);
      expect(sent).toEqual([await manifestOf(sdlWithEnvEntry(`API_TOKEN=${token}`)), await manifestOf(sdlWithEnvEntry(`API_TOKEN=${token}`))]);
      expect(sent.join("")).not.toContain("ac-secret://");
    });

    it("refuses with 502 provider_unreachable and broadcasts nothing when the provider cannot be reached", async () => {
      const { userApiKeySecret, wallets } = await mockPersistedUser();
      const dseq = "1234";
      const provider = createAkashAddress();
      await createProvider({ owner: provider, deletedHeight: null });
      vi.mocked(providerService.assertReachable).mockRestore();
      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .get(`/akash/market/${marketVersion}/leases/list?filters.owner=${wallets[0].address}&filters.dseq=${dseq}`)
        .reply(200, { leases: [], pagination: { next_key: null, total: "0" } })
        .get(
          `/akash/market/${marketVersion}/bids/list?filters.owner=${wallets[0].address}&filters.dseq=${dseq}&filters.gseq=1&filters.oseq=1&filters.provider=${provider}`
        )
        .reply(200, { bids: [], pagination: { next_key: null, total: "0" } });
      nock(container.resolve(DeploymentConfigService).get("PROVIDER_PROXY_URL"))
        .post("/", body => (body as { url: string }).url.endsWith("/version"))
        .reply(502, "Provider is temporarily unavailable");

      const response = await postLeases({ userApiKeySecret, dseq, manifest: CLIENT_MANIFEST, provider });

      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({ code: "provider_unreachable" });
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(providerService.sendManifest).not.toHaveBeenCalled();
    });

    it("falls back on the manifest the request carried for a dseq it recorded nothing for", async () => {
      const { userApiKeySecret, wallets } = await mockPersistedUser();
      const dseq = "1234";
      mockLeaseChain({ wallets, dseq });

      const response = await postLeases({ userApiKeySecret, dseq, manifest: CLIENT_MANIFEST });

      expect(response.status).toBe(200);
      expect(providerService.sendManifest).toHaveBeenCalledWith(expect.objectContaining({ manifest: CLIENT_MANIFEST }));
    });

    it("falls back for a deployment predating the recording, whose row carries no sdl", async () => {
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      const dseq = "1234";
      await runAsUser(user, () => container.resolve(DeploymentSettingRepository).createDefaultIfMissing({ userId: user.id, dseq }));
      mockLeaseChain({ wallets, dseq });

      const response = await postLeases({ userApiKeySecret, dseq, manifest: CLIENT_MANIFEST });

      expect(response.status).toBe(200);
      expect(providerService.sendManifest).toHaveBeenCalledWith(expect.objectContaining({ manifest: CLIENT_MANIFEST }));
    });

    it("refuses a definition whose sdl references a value it holds none of, rather than falling back", async () => {
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      const dseq = "1234";
      await recordDefinition({ user, dseq, sdl: sdlWithEnvEntry("API_TOKEN=ac-secret://API_TOKEN") });
      mockLeaseChain({ wallets, dseq });

      const response = await postLeases({ userApiKeySecret, dseq, manifest: CLIENT_MANIFEST });

      expect(response.status).toBe(500);
      expect(providerService.sendManifest).not.toHaveBeenCalled();
    });

    it("fails a lease whose stored token was tampered with, leaving the row intact", async () => {
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      const dseq = "1234";
      const token = randomUUID();
      await recordDefinition({ user, dseq, sdl: sdlWithEnvEntry("API_TOKEN=ac-secret://API_TOKEN"), secrets: { API_TOKEN: token } });
      const repository = container.resolve(DeploymentSettingRepository);
      const stored = await repository.findOneBy({ userId: user.id, dseq });
      const tampered = tamper(stored!.sealedSecrets!);
      await runAsUser(user, () =>
        repository.upsertDefinition({ userId: user.id, dseq, sdl: stored!.sdl!, manifestVersion: stored!.manifestVersion!, sealedSecrets: tampered })
      );
      mockLeaseChain({ wallets, dseq });

      const response = await postLeases({ userApiKeySecret, dseq, manifest: CLIENT_MANIFEST });
      const body = await response.text();

      expect(response.status).toBe(500);
      expect(body).not.toContain(token);
      expect(providerService.sendManifest).not.toHaveBeenCalled();
      const after = await repository.findOneBy({ userId: user.id, dseq });
      expect(after).toMatchObject({ sdl: stored!.sdl, manifestVersion: stored!.manifestVersion, sealedSecrets: tampered });
    });

    it("returns not found for another user's dseq, resolving none of their stored values", async () => {
      const owner = await mockPersistedUser();
      const dseq = "1234";
      const token = randomUUID();
      await recordDefinition({ user: owner.user, dseq, sdl: sdlWithEnvEntry("API_TOKEN=ac-secret://API_TOKEN"), secrets: { API_TOKEN: token } });
      const stranger = await mockPersistedUser();
      mockLeaseChain({ wallets: stranger.wallets, dseq, deploymentFound: false });

      const response = await postLeases({ userApiKeySecret: stranger.userApiKeySecret, dseq, manifest: CLIENT_MANIFEST });

      expect(response.status).toBe(404);
      expect(providerService.sendManifest).not.toHaveBeenCalled();
      expect(JSON.stringify(vi.mocked(providerService.sendManifest).mock.calls)).not.toContain(token);
    });

    it("derives the same bytes for a lease repeated on one deployment, sending them both times", async () => {
      const { userApiKeySecret, user, wallets } = await mockPersistedUser();
      const dseq = "1234";
      await recordDefinition({ user, dseq, sdl: sdlWithEnvEntry("API_TOKEN=ac-secret://API_TOKEN"), secrets: { API_TOKEN: randomUUID() } });
      mockLeaseChain({ wallets, dseq });

      const first = await postLeases({ userApiKeySecret, dseq, manifest: CLIENT_MANIFEST });
      const second = await postLeases({ userApiKeySecret, dseq, manifest: CLIENT_MANIFEST });

      expect([first.status, second.status]).toEqual([200, 200]);
      const sent = vi.mocked(providerService.sendManifest).mock.calls.map(([options]) => options.manifest);
      expect(sent).toHaveLength(2);
      expect(sent[0]).toBe(sent[1]);
      expect(sent[0]).not.toBe(CLIENT_MANIFEST);
    });

    it("completes a lease an earlier attempt landed, queueing its funding and alert once however often it is requested", async () => {
      const { userApiKeySecret, user, wallets } = await mockPersistedUser({ isTrialing: false });
      const dseq = createDseq();
      const provider = createAkashAddress();
      await recordDefinition({ user, dseq, sdl: sdlMock("hello-world-sdl.yml") });
      mockLeaseChain({ wallets, dseq, leasedTo: provider });

      const first = await postLeases({ userApiKeySecret, dseq, manifest: CLIENT_MANIFEST, provider });
      const second = await postLeases({ userApiKeySecret, dseq, manifest: CLIENT_MANIFEST, provider });

      expect([first.status, second.status]).toEqual([200, 200]);
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(providerService.sendManifest).toHaveBeenCalledTimes(2);
      expect(await followUpJobsOf(dseq, wallets[0])).toEqual({ funding: 1, alert: 1 });
    });

    it("reports success for a retry whose lease a lagging node hid, rather than refusing its bid as no longer open", async () => {
      const { userApiKeySecret, user, wallets } = await mockPersistedUser({ isTrialing: false });
      const dseq = createDseq();
      const provider = createAkashAddress();
      const leasedBid = createBid({ owner: wallets[0].address!, dseq, gseq: 1, oseq: 1, provider });
      leasedBid.bid.state = "active";
      await recordDefinition({ user, dseq, sdl: sdlMock("hello-world-sdl.yml") });
      hideLeasesOnce({ wallets, dseq });
      mockLeaseChain({ wallets, dseq, leasedTo: provider, bids: [leasedBid] });

      const response = await postLeases({ userApiKeySecret, dseq, manifest: CLIENT_MANIFEST, provider });

      expect(response.status).toBe(200);
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(providerService.sendManifest).toHaveBeenCalledTimes(1);
      expect(await followUpJobsOf(dseq, wallets[0])).toEqual({ funding: 1, alert: 1 });
    });

    it("answers an attempt the signer could not settle as undecided, then completes its lease on the retry", async () => {
      const { userApiKeySecret, user, wallets } = await mockPersistedUser({ isTrialing: false });
      const dseq = createDseq();
      const provider = createAkashAddress();
      await recordDefinition({ user, dseq, sdl: sdlMock("hello-world-sdl.yml") });
      hideLeasesOnce({ wallets, dseq, times: 2 });
      mockLeaseChain({ wallets, dseq, leasedTo: provider });
      vi.mocked(signerService.executeDecodedTxByUserWallet).mockRejectedValueOnce(new TxOutcomeUnknownError("tx-hash"));

      const undecided = await postLeases({ userApiKeySecret, dseq, manifest: CLIENT_MANIFEST, provider });
      const retry = await postLeases({ userApiKeySecret, dseq, manifest: CLIENT_MANIFEST, provider });

      expect([undecided.status, retry.status]).toEqual([504, 200]);
      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledTimes(1);
      expect(providerService.sendManifest).toHaveBeenCalledTimes(1);
      expect(await followUpJobsOf(dseq, wallets[0])).toEqual({ funding: 1, alert: 1 });
    });

    function hideLeasesOnce({ wallets, dseq, times = 1 }: { wallets: UserWalletOutput[]; dseq: string; times?: number }) {
      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .get(`/akash/market/${marketVersion}/leases/list?filters.owner=${wallets[0].address}&filters.dseq=${dseq}`)
        .times(times)
        .reply(200, { leases: [], pagination: { next_key: null, total: "0" } });
    }

    async function followUpJobsOf(dseq: string, wallet: UserWalletOutput) {
      const [funding, alert] = await Promise.all([
        findJobRows(FundDeploymentCommand[JOB_NAME], { singletonKey: `FundDeploymentCommand.${dseq}.${wallet.id}` }),
        findJobRows(EnableDeploymentAlertCommand[JOB_NAME], { singletonKey: `EnableDeploymentAlertCommand.${dseq}.${wallet.id}` })
      ]);

      return { funding: funding.length, alert: alert.length };
    }

    function sdlMock(name: string) {
      return fs.readFileSync(path.resolve(__dirname, `../mocks/${name}`), "utf8");
    }

    function sdlWithEnvEntry(entry: string) {
      return sdlMock("hello-world-sdl.yml").replace("    expose:", `    env:\n      - "${entry}"\n    expose:`);
    }

    async function manifestOf(sdl: string) {
      const result = await container.resolve(SdlService).generateManifest(sdl);

      return manifestToSortedJSON((result as Extract<typeof result, { ok: true }>).value.groups);
    }

    function tamper(token: string) {
      const segments = token.split(".");
      const ciphertext = Buffer.from(segments[3], "base64url");
      ciphertext[0] ^= 0xff;
      segments[3] = ciphertext.toString("base64url");

      return segments.join(".");
    }

    async function recordDefinition({ user, dseq, sdl, secrets }: { user: UserOutput; dseq: string; sdl: string; secrets?: Record<string, string> }) {
      const sealedSecrets = secrets ? await sealForStorage(user, dseq, secrets) : null;

      await runAsUser(user, () =>
        container.resolve(DeploymentSettingRepository).upsertDefinition({ userId: user.id, dseq, sdl, manifestVersion: "AAAA", sealedSecrets })
      );
    }

    async function sealForStorage(user: { id: string }, dseq: string, secrets: Record<string, string>) {
      return await container.resolve(ExecutionContextService).runWithContext(async () => {
        container.resolve(AuthService).currentUser = mock<UserOutput>({ id: user.id });

        return await container.resolve(SdlSecretsService).sealForStorage({ userId: user.id, dseq, secrets });
      });
    }

    function mockLeaseChain({
      wallets,
      dseq,
      deploymentFound = true,
      leaseExists = true,
      bids = [],
      leasedTo
    }: {
      wallets: UserWalletOutput[];
      dseq: string;
      deploymentFound?: boolean;
      leaseExists?: boolean;
      bids?: Bid[];
      leasedTo?: string;
    }) {
      const address = wallets[0].address;
      const restUrl = container.resolve(CORE_CONFIG).REST_API_NODE_URL;
      const leases = leaseExists
        ? createManyLeaseApiResponses(1, { owner: address!, dseq, state: "active", ...(leasedTo && { gseq: 1, oseq: 1, provider: leasedTo }) })
        : [];

      nock(restUrl)
        .persist()
        .get(`/akash/market/${marketVersion}/bids/list`)
        .query(query => query["filters.owner"] === address && query["filters.dseq"] === dseq)
        .reply(200, { bids, pagination: { next_key: null, total: String(bids.length) } });

      nock(restUrl).persist().get(`/akash/market/${marketVersion}/leases/list?filters.owner=${address}&filters.dseq=${dseq}`).reply(200, { leases });
      nock(restUrl)
        .persist()
        .get(`/akash/market/${marketVersion}/leases/list?filters.owner=${address}&filters.dseq=${dseq}&pagination.limit=1000`)
        .reply(200, { leases });

      if (!deploymentFound) {
        nock(restUrl)
          .persist()
          .get(`/akash/deployment/${deploymentVersion}/deployments/info?id.owner=${address}&id.dseq=${dseq}`)
          .reply(404, { code: 404, message: "Deployment not found" });

        return;
      }

      nock(restUrl)
        .persist()
        .get(`/akash/deployment/${deploymentVersion}/deployments/info?id.owner=${address}&id.dseq=${dseq}`)
        .reply(200, createDeploymentInfoSeed({ owner: address!, dseq }));
    }

    function postLeases({
      userApiKeySecret,
      dseq,
      manifest,
      providers = 1,
      provider
    }: {
      userApiKeySecret: string;
      dseq: string;
      manifest: string;
      providers?: number;
      provider?: string;
    }) {
      return app.request("/v1/leases", {
        method: "POST",
        body: JSON.stringify({
          manifest,
          leases: Array.from({ length: providers }, (_, index) => ({ dseq, gseq: index + 1, oseq: 1, provider: provider ?? createAkashAddress() }))
        }),
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });
    }
  });

  describe("GET /v1/addresses/{address}/deployments/{skip}/{limit}", () => {
    it("returns deployment by dseq", async () => {
      const dseq = "1234";
      const { userApiKeySecret, wallets } = await mockPersistedUser();
      await setupDeploymentInfoMock(wallets, dseq);

      const response = await app.request(`/v1/addresses/${wallets[0].address}/deployments/0/1?status=active`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      const result = await response.json();
      expect(result).toEqual({
        count: 1,
        results: [
          expect.objectContaining({
            owner: wallets[0].address,
            dseq,
            status: "active",
            createdHeight: expect.any(Number),
            escrowAccount: expect.any(Object),
            cpuUnits: expect.any(Number),
            gpuUnits: expect.any(Number),
            memoryQuantity: expect.any(Number),
            storageQuantity: expect.any(Number),
            leases: expect.arrayContaining([expect.any(Object)])
          })
        ]
      });
    });
  });

  describe("GET /v1/deployment/{owner}/{dseq}", () => {
    it("returns deployment by owner and dseq", async () => {
      const dseq = "1234";
      const { userApiKeySecret, wallets } = await mockPersistedUser();
      await setupDeploymentInfoMock(wallets, dseq);

      const response = await app.request(`/v1/deployment/${wallets[0].address}/${dseq}`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { owner: string; dseq: string };
      expect(result.owner).toEqual(wallets[0].address);
      expect(result.dseq).toEqual(dseq);
    });

    it("lists the deployment's indexed leases when the chain cannot list them", async () => {
      const { userApiKeySecret, wallets } = await mockPersistedUser();
      const owner = wallets[0].address!;
      const dseq = createDseq();
      const deploymentInfo = createDeploymentInfoSeed({ owner, dseq, groups: createDeploymentInfoGroupsFromSdl({ sdl: HELLO_WORLD_SDL, owner, dseq }) });
      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .get(`/akash/deployment/${deploymentVersion}/deployments/info?id.owner=${owner}&id.dseq=${dseq}`)
        .reply(200, deploymentInfo);
      nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
        .persist()
        .get(`/akash/market/${marketVersion}/leases/list?filters.owner=${owner}&filters.dseq=${dseq}`)
        .reply(503, "Service Unavailable");
      const deployment = await createDeployment({ owner, dseq });
      const group = await createDeploymentGroup({ deploymentId: deployment.id, owner, dseq, gseq: 1 });
      const provider = await createProvider();
      await createLease({ deploymentId: deployment.id, deploymentGroupId: group.id, owner, dseq, gseq: 1, oseq: 1, providerAddress: provider.owner });

      const response = await app.request(`/v1/deployment/${owner}/${dseq}`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(200);
      const result = (await response.json()) as { leases: { gseq: number; oseq: number; status: string }[] };
      expect(result.leases.map(({ gseq, oseq, status }) => ({ gseq, oseq, status }))).toEqual([{ gseq: 1, oseq: 1, status: "active" }]);
    });

    it("returns 404 when deployment is not found", async () => {
      const dseq = "1234";
      const { userApiKeySecret, wallets } = await mockPersistedUser();
      await setupDeploymentInfoMock(wallets, dseq);

      const response = await app.request(`/v1/deployment/${wallets[0].address}/9876`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(404);
    });

    it("returns 400 when owner is not a valid akash address", async () => {
      const { userApiKeySecret } = await mockPersistedUser();

      const response = await app.request(`/v1/deployment/invalid/1234`, {
        method: "GET",
        headers: new Headers({ "Content-Type": "application/json", "x-api-key": userApiKeySecret })
      });

      expect(response.status).toBe(400);
    });
  });
});
