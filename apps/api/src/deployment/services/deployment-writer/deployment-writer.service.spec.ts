import type { SDLInput, ValidationError } from "@akashnetwork/chain-sdk";
import { yaml } from "@akashnetwork/chain-sdk";
import { DeploymentReclamation } from "@akashnetwork/chain-sdk/private-types/akash.v1";
import { MsgCloseDeployment, MsgCreateDeployment, MsgUpdateDeployment } from "@akashnetwork/chain-sdk/private-types/akash.v1beta4";
import { mock, type MockProxy } from "@akashnetwork/dev-config/test/mock";
import type { BalanceHttpService, DeploymentHttpService } from "@akashnetwork/http-sdk";
import type { AnyAbility } from "@casl/ability";
import { faker } from "@faker-js/faker";
import { afterEach, describe, expect, it, vi } from "bun:test";
import createError, { NotFound } from "http-errors";
import { randomUUID } from "node:crypto";

import { ACTIVITIES_DEDUPE_KEY_INDEX } from "@src/activity/model-schemas";
import type { ActivityService } from "@src/activity/services/activity/activity.service";
import type { UserWalletRepository, WalletInitialized } from "@src/billing/repositories";
import type { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { ChainErrorService } from "@src/billing/services/chain-error/chain-error.service";
import type { DeploymentDepositLedgerService } from "@src/billing/services/deployment-deposit-ledger/deployment-deposit-ledger.service";
import { TxNotIncludedError, TxOutcomeUnknownError } from "@src/billing/services/external-signer-http-sdk/tx-outcome.error";
import type { ManagedSignerService } from "@src/billing/services/managed-signer/managed-signer.service";
import { RpcMessageService } from "@src/billing/services/rpc-message-service/rpc-message.service";
import type { TxManagerService } from "@src/billing/services/tx-manager/tx-manager.service";
import type { WalletReaderService } from "@src/billing/services/wallet-reader/wallet-reader.service";
import type { CreateLogger, JobQueueService, TxService } from "@src/core";
import { JOB_NAME } from "@src/core";
import type { AnalyticsService } from "@src/core/services/analytics/analytics.service";
import type { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import type { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import type { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { MAX_SUBMITTED_SDL_LENGTH, SDL_MAX_LENGTH } from "@src/deployment/config/sdl.config";
import type { DeploymentResponse } from "@src/deployment/http-schemas/deployment.schema";
import type { DeploymentSettingRepository, DeploymentSettingsOutput } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import { APPLY_DEPLOYMENT_UPDATE_RETRY_OPTIONS, ApplyDeploymentUpdate } from "@src/deployment/services/apply-deployment-update/apply-deployment-update.job";
import { CLOSE_DEPLOYMENT_RETRY_OPTIONS, CloseDeployment, closeDeploymentKeyFor } from "@src/deployment/services/close-deployment/close-deployment.job";
import { CREATE_DEPLOYMENT_RETRY_OPTIONS, CreateDeployment, createDeploymentKeyFor } from "@src/deployment/services/create-deployment/create-deployment.job";
import { DeleteUnbackedDeploymentSetting } from "@src/deployment/services/delete-unbacked-deployment-setting/delete-unbacked-deployment-setting.handler";
import type { DeploymentPresenceService } from "@src/deployment/services/deployment-presence/deployment-presence.service";
import type { LeaseGpuDetectionJobService } from "@src/deployment/services/lease-gpu-detection-job/lease-gpu-detection-job.service";
import {
  ReconcileDeploymentClose,
  reconcileDeploymentCloseOptionsFor
} from "@src/deployment/services/reconcile-deployment-close/reconcile-deployment-close.job";
import {
  ReconcileDeploymentCreate,
  reconcileDeploymentCreateOptionsFor
} from "@src/deployment/services/reconcile-deployment-create/reconcile-deployment-create.job";
import {
  ReconcileDeploymentUpdate,
  reconcileDeploymentUpdateOptionsFor
} from "@src/deployment/services/reconcile-deployment-update/reconcile-deployment-update.job";
import type { GenerateResolvedManifestResult, SdlManifest, SdlService } from "@src/deployment/services/sdl/sdl.service";
import { SdlPatchService } from "@src/deployment/services/sdl-patch/sdl-patch.service";
import { MAX_ECHOED_REFERENCE_LENGTH, SdlReferenceService } from "@src/deployment/services/sdl-reference/sdl-reference.service";
import type { ReceiveSdlSecretsResult, SdlSecretsService } from "@src/deployment/services/sdl-secrets/sdl-secrets.service";
import { SdlSecretsDerivationService } from "@src/deployment/services/sdl-secrets-derivation/sdl-secrets-derivation.service";
import type { SdlSecretsInheritanceService } from "@src/deployment/services/sdl-secrets-inheritance/sdl-secrets-inheritance.service";
import type { SdlSecrets } from "@src/deployment/services/sdl-secrets-unsealer/sdl-secrets-unsealer.service";
import type { UserGpuBidCheckService } from "@src/deployment/services/user-gpu-bid-check/user-gpu-bid-check.service";
import type { OnChainGroupSpec } from "@src/deployment/utils/changed-group-resources/changed-group-resources";
import { closedActivityOf, failedCloseActivityOf } from "@src/deployment/utils/close-activity/close-activity";
import { createdActivityOf, creatingActivityOf, failedCreateActivityOf } from "@src/deployment/utils/create-activity/create-activity";
import { decodeCreateDeploymentMessage, encodeCreateDeploymentMessage } from "@src/deployment/utils/create-deployment-message/create-deployment-message";
import { EXPANDED_SDL_TOO_LARGE_MESSAGE } from "@src/deployment/utils/sdl-for-storage/sdl-for-storage";
import { failedUpdateActivityOf, pendingUpdateActivityOf, renamedActivityOf, updatedActivityOf } from "@src/deployment/utils/update-activity/update-activity";
import type { ProviderService } from "@src/provider/services/provider/provider.service";
import { SECRET_UNREADABLE_ERROR_MESSAGE } from "@src/secret/config/secret-at-rest.config";
import type { TemplateUsageEventRepository } from "@src/template-marketplace/repositories/template-usage-event/template-usage-event.repository";
import type { MarketplaceTemplateService } from "@src/template-marketplace/services/marketplace-template/marketplace-template.service";
import { TemplateUsageService } from "@src/template-marketplace/services/template-usage/template-usage.service";
import type { UserRepository } from "@src/user/repositories";
import type { TrialWorkloadProbeJobService } from "@src/workload-abuse/services/trial-workload-probe-job/trial-workload-probe-job.service";
import type { DeploymentConfigService } from "../deployment-config/deployment-config.service";
import type { DeploymentOrganizationActivityService } from "../deployment-organization-activity/deployment-organization-activity.service";
import type { DeploymentProjectService } from "../deployment-project/deployment-project.service";
import type { DeploymentReaderService } from "../deployment-reader/deployment-reader.service";
import type { StaleManagedDeploymentsCleanerService } from "../stale-managed-deployments-cleaner/stale-managed-deployments-cleaner.service";
import { type AcceptedDeploymentCreate, DeploymentWriterService } from "./deployment-writer.service";

import { mockConfigService } from "@test/mocks/config-service.mock";
import { createActivity } from "@test/seeders/activity.seeder";
import { createDeploymentInfoErrorSeed, createDeploymentInfoGroupSeed, createDeploymentInfoSeed } from "@test/seeders/deployment-info.seeder";
import { createUniqueViolation } from "@test/seeders/unique-violation.seeder";
import { createOrganizationWallet } from "@test/seeders/user-wallet.seeder";

const ALIASED_FILLER = "x".repeat(4096);
const ENV_VALUE = faker.string.alphanumeric(24);
const REGISTRY_USERNAME = faker.string.alphanumeric(10);
const REGISTRY_PASSWORD = faker.internet.password();
const DEPLOYMENT_SETTING_ID = faker.string.uuid();
const GRACE_IN_MIN = 60;
const SIGNER_REQUEST_TIMEOUT_MS = 180_000;
const RETRY_LIMIT = 47;
const RETRY_DELAY_MAX_IN_MIN = 30;
const RETRY_DELAY_IN_SEC = 30;
const COMPENSATION_JOB_ID = faker.string.uuid();
const PROJECT_ID = faker.string.uuid();
const TEMPLATE_ID = faker.string.uuid();
const TEMPLATE_VERSION_ID = faker.string.uuid();
const RECORDED_VERSION = Buffer.from(new Uint8Array([4, 5, 6])).toString("base64");
const ACCEPTED_DSEQ = "1748400000000";
const ADOPTED_TX = { code: 0, hash: "", transactionHash: "", rawLog: "" };
const RECORDED_AT = "2026-01-01T00:00:00.000Z";
const LAST_CREATE_ATTEMPT_AT = "2026-01-01T00:20:00.000Z";
const SEAL = `${faker.string.alphanumeric(16)}.${faker.string.alphanumeric(16)}`;
const SEALED_TOKEN = `${faker.string.alphanumeric(16)}.${faker.string.alphanumeric(16)}`;

function sdlAround(serviceBody: string, extraPlacement = ""): string {
  return `version: "2.0"
services:
  web:
    image: nginx
${serviceBody}    expose:
      - port: 3000
        as: 80
        to:
          - global: true
profiles:
  compute:
    web:
      resources:
        cpu:
          units: 0.5
        memory:
          size: 512Mi
        storage:
          - size: 512Mi
  placement:
    dcloud:
      pricing:
        web:
          denom: uakt
          amount: 1000
${extraPlacement}deployment:
  web:
    dcloud:
      profile: web
      count: 1`;
}

const SDL_WITH_SECRETS = sdlAround(`    credentials:
      host: registry.example.test
      username: ${REGISTRY_USERNAME}
      password: ${REGISTRY_PASSWORD}
    env:
      - API_TOKEN=${ENV_VALUE}
`);

const READABLE_ENV_VALUE = faker.string.alphanumeric(12);

const SDL_WITH_A_SECRET_AND_A_READABLE_ENV_VALUE = sdlAround(`    env:
      - API_TOKEN=${ENV_VALUE}
      - LOG_LEVEL=${READABLE_ENV_VALUE}
`);

const SDL_ALIASING_ONE_SCALAR = sdlAround(`    args:
      - &payload ${ALIASED_FILLER}
${Array.from({ length: 511 }, () => "      - *payload").join("\n")}
`);

/** Past what the console stores only because its env values are kept, and carrying one a refusal must not echo. */
const SDL_TOO_LONG_ONCE_VALUES_ARE_KEPT = sdlAround(`    env:
      - API_TOKEN=${ENV_VALUE}
${Array.from({ length: 40 }, () => `      - FILLER=${"z".repeat(4096)}`).join("\n")}
`);

/** A valid SDL with nothing in it worth sealing, so a write that must state a token has null to state. */
const SDL_WITHOUT_SECRETS = sdlAround("");

const SDL_PRICED_IN_USDC = SDL_WITHOUT_SECRETS.replace("denom: uakt", "denom: ibc/170C677610AC31DF0904FFE09CD3B5C657492170E7E52372E48756B71E56F2F1");

/** `js-yaml` trims the end of the line it quotes and never the start, so it is the variable name below that carries the leak assertion: this value survives untruncated at ten characters but would not at thirty-two. */
const MALFORMED_SDL_VALUE = faker.string.alphanumeric(10);

/** Not YAML at all, and carrying an env value, because a `js-yaml` message quotes the lines around the one it failed on. */
const MALFORMED_SDL_CARRYING_A_VALUE = `version: "2.0"
services:
  web:
    image: nginx
    env:
      - LEAKED=${MALFORMED_SDL_VALUE}
     bad: indentation
`;

/** An SDL with no anchors at all whose serialized length alone puts it past what the console stores. */
const SDL_TOO_LONG_WITHOUT_ALIASES = sdlAround(`    args:
${Array.from({ length: 40 }, () => `      - ${"z".repeat(4096)}`).join("\n")}
`);

const SDL_ALIASING_A_DAG = sdlAround(
  "",
  `    unused:
      attributes:
        a0: &a0 []
${Array.from({ length: 24 }, (_, level) => `        a${level + 1}: &a${level + 1} [*a${level}, *a${level}]`).join("\n")}
      pricing:
        web:
          denom: uakt
          amount: 1000
`
);

const CLIENT_SEAL = "client.seal.aaa.bbb.ccc";

function deploymentExistsError() {
  return createError(400, "Failed to create deployment: Deployment with provided dseq and owner already exists", {
    originalError: new Error("failed to execute message; message index: 0: Deployment exists")
  });
}

const SOURCE_DSEQ = "1420000000001";

/** Answers one reference from the request while leaving credentials in the clear, so a create stores both what was supplied and what the console took out. */
const SDL_REFERENCING_A_SUPPLIED_VALUE = sdlAround(`    credentials:
      host: registry.example.test
      username: ${REGISTRY_USERNAME}
      password: ${REGISTRY_PASSWORD}
    env:
      - TOKEN=ac-secret://TOKEN
`);

/** A redeploy submits the sdl a previous deployment stored, so every value it needs already stands as a reference. */
const SDL_OF_A_REDEPLOY = sdlAround(`    env:
      - API_TOKEN=ac-secret://API_TOKEN
      - DATABASE_URL=ac-secret://DATABASE_URL
`);

/** The same document with one value still in the clear, so the console derives a name of its own beside the inherited ones. */
const SDL_OF_A_REDEPLOY_WITH_PLAINTEXT = sdlAround(`    env:
      - API_TOKEN=ac-secret://API_TOKEN
      - LOG_LEVEL=${ENV_VALUE}
`);

describe(DeploymentWriterService.name, () => {
  const wallet: WalletInitialized = {
    id: 1,
    userId: "user-1",
    organizationId: "personal-organization-1",
    address: "akash1testaddr",
    creditAmount: 100,
    deploymentAllowance: 50,
    feeAllowance: 10
  } as WalletInitialized;

  const manifestValue = {
    groups: [{ name: "test-group", services: [{ name: "web" }] }],
    groupSpecs: [{ name: "test-group", resources: [] }]
  };

  const resolvedManifestValue = {
    groups: [{ name: "resolved-group", services: [{ name: "web", expose: [{ global: true }] }] }],
    groupSpecs: [{ name: "resolved-group", resources: [] }]
  };

  const INTERNAL_ONLY_MANIFEST = mock<SdlManifest>({
    groups: [{ name: "resolved-group", services: [{ name: "web", expose: [{ global: false }] }] }],
    groupSpecs: [{ name: "resolved-group", resources: [] }]
  });

  const NO_GLOBAL_EXPOSURE_REFUSAL =
    "Invalid SDL: at least one service must expose a port with `global: true`, because providers refuse a deployment that exposes none";

  const parsedSdlValue = { services: { web: { image: "nginx" } } };

  const deploymentData: DeploymentResponse = {
    deployment: {
      id: { owner: wallet.address, dseq: "100" },
      state: "active",
      hash: Buffer.from(new Uint8Array([1, 2, 3])).toString("base64"),
      created_at: "2026-01-01"
    },
    leases: [
      {
        id: { owner: wallet.address, dseq: "100", gseq: 1, oseq: 1, provider: "provider-1", bseq: 1 },
        state: "active",
        price: { denom: "uakt", amount: "1000" },
        created_at: "2026-01-01",
        closed_on: "",
        status: null
      }
    ],
    escrow_account: {
      id: { scope: "deployment", xid: "100" },
      state: {
        owner: wallet.address,
        state: "open",
        transferred: [],
        settled_at: "0",
        funds: [],
        deposits: []
      }
    }
  };

  const savedVersion = Buffer.from(new Uint8Array([4, 5, 6])).toString("base64");

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe("create", () => {
    it("schedules the gpu bid checks of a configure page create once it reaches the chain", async () => {
      const { service, userGpuBidCheckService } = setup();
      vi.spyOn(Date, "now").mockReturnValue(Number(ACCEPTED_DSEQ));

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, recordGpuBids: true });

      expect(userGpuBidCheckService.scheduleFor).toHaveBeenCalledWith(expect.objectContaining({ dseq: ACCEPTED_DSEQ, message: expect.any(String) }));
    });

    it("schedules no gpu bid check for a create made elsewhere than the configure page", async () => {
      const { service, userGpuBidCheckService } = setup();

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(userGpuBidCheckService.scheduleFor).not.toHaveBeenCalled();
    });

    it("schedules no gpu bid check for a create the chain refuses", async () => {
      const { service, signerService, userGpuBidCheckService } = setup();
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(createError(402, "Not enough balance to cover the deployment deposit."));

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, recordGpuBids: true })).rejects.toMatchObject({ status: 402 });

      expect(userGpuBidCheckService.scheduleFor).not.toHaveBeenCalled();
    });

    it("records the create as succeeded in the caller's activity feed once it reaches the chain", async () => {
      const { service, activityService } = setup();
      vi.spyOn(Date, "now").mockReturnValue(Number(ACCEPTED_DSEQ));

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(activityService.record).toHaveBeenCalledTimes(1);
      expect(activityService.record).toHaveBeenCalledWith({
        ...createdActivityOf({ userId: "user-1", dseq: ACCEPTED_DSEQ }),
        organizationId: wallet.organizationId
      });
    });

    it("records nothing in the activity feed for a create refused before it is recorded", async () => {
      const { service, signerService, activityService } = setup();
      signerService.assertCanBroadcast.mockRejectedValue(createError(402, "Not enough balance to cover the deployment deposit."));

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS })).rejects.toMatchObject({ status: 402 });

      expect(activityService.record).not.toHaveBeenCalled();
      expect(activityService.open).not.toHaveBeenCalled();
    });

    it("records a create the chain refuses as failed with the reason the caller was given", async () => {
      const { service, signerService, activityService } = setup();
      vi.spyOn(Date, "now").mockReturnValue(Number(ACCEPTED_DSEQ));
      const refusal = createError(402, "Not enough balance to cover the deployment deposit.");
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(refusal);

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS })).rejects.toBe(refusal);

      expect(activityService.record).toHaveBeenCalledTimes(1);
      expect(activityService.record).toHaveBeenCalledWith({
        ...failedCreateActivityOf({ userId: "user-1", dseq: ACCEPTED_DSEQ }, refusal),
        organizationId: wallet.organizationId
      });
      expect(activityService.open).not.toHaveBeenCalled();
    });

    it("records a create whose outcome is undecided as pending under its hash, with a check queued to settle it in the same transaction", async () => {
      const { service, signerService, activityService, jobQueueService, txService } = setup();
      vi.useFakeTimers({ now: new Date(Number(ACCEPTED_DSEQ)), toFake: ["Date"] });
      const undecided = new TxOutcomeUnknownError("ABCDEF");
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(undecided);

      const { accepted, created } = await createSpyingOnAccepted(service, () => service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS }));
      await expect(created).rejects.toBe(undecided);

      const [[opened]] = activityService.open.mock.calls;
      expect(opened).toEqual({ id: expect.any(String), ...failedCreateActivityOf(accepted, undecided), organizationId: wallet.organizationId });
      expect(opened.meta).toEqual({ dseq: ACCEPTED_DSEQ, txHash: "ABCDEF" });
      expect(jobQueueService.enqueue).toHaveBeenLastCalledWith(
        new ReconcileDeploymentCreate({ ...accepted, activityId: opened.id }),
        reconcileDeploymentCreateOptionsFor(opened.id, new Date(Number(ACCEPTED_DSEQ)))
      );
      expect(txService.transaction).toHaveBeenCalledTimes(2);
      expect(activityService.record).not.toHaveBeenCalled();
    });

    it("leaves a create that failed after it may have been broadcast pending, with a check queued to settle it from the chain", async () => {
      const { service, signerService, activityService, jobQueueService } = setup();
      vi.useFakeTimers({ now: new Date(Number(ACCEPTED_DSEQ)), toFake: ["Date"] });
      const followUpFailure = new Error("connection terminated");
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(followUpFailure);

      const { accepted, created } = await createSpyingOnAccepted(service, () => service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS }));
      await expect(created).rejects.toBe(followUpFailure);

      const [[opened]] = activityService.open.mock.calls;
      expect(opened).toEqual({ id: expect.any(String), ...creatingActivityOf(accepted), organizationId: wallet.organizationId });
      expect(jobQueueService.enqueue).toHaveBeenLastCalledWith(
        new ReconcileDeploymentCreate({ ...accepted, activityId: opened.id }),
        reconcileDeploymentCreateOptionsFor(opened.id, new Date(Number(ACCEPTED_DSEQ)))
      );
      expect(activityService.record).not.toHaveBeenCalled();
    });

    it("still answers with the undecided outcome of a create it cannot record", async () => {
      const { service, signerService, activityService, logger } = setup();
      vi.spyOn(Date, "now").mockReturnValue(Number(ACCEPTED_DSEQ));
      const undecided = new TxOutcomeUnknownError("ABCDEF");
      const recordFailure = new Error("connection reset");
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(undecided);
      activityService.open.mockRejectedValue(recordFailure);

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS })).rejects.toBe(undecided);

      expect(logger.error).toHaveBeenCalledWith({ event: "UNDECIDED_CREATE_RECORD_FAILED", userId: "user-1", dseq: ACCEPTED_DSEQ, error: recordFailure });
    });

    it("creates a deployment with a millisecond-timestamp dseq", async () => {
      const { service, signerService, rpcMessageService } = setup();
      const dseq = 1748400000000;
      vi.spyOn(Date, "now").mockReturnValue(dseq);
      const txResult = { code: 0, transactionHash: "tx-hash", hash: "tx-hash", rawLog: "" };
      signerService.executeDecodedTxByUserWallet.mockResolvedValue(txResult);

      const result = await service.create({ userId: "user-1", sdl: "valid-sdl" });
      const [createMsg] = rpcMessageService.getCreateDeploymentMsg.mock.results.map(({ value }) => value);

      expect(result.dseq).toBe(dseq.toString());
      expect(result.signTx).toBe(txResult);
      expect(rpcMessageService.getCreateDeploymentMsg).toHaveBeenCalledWith(
        expect.objectContaining({
          owner: wallet.address,
          dseq: dseq.toString(),
          groups: resolvedManifestValue.groupSpecs,
          denom: "uakt",
          amount: 500000
        })
      );
      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledWith(wallet, [createMsg], { actingUserId: "user-1" });
    });

    it("asks the signer whether the create can be broadcast before sealing or recording anything", async () => {
      const { service, signerService, rpcMessageService, sdlSecretsService, deploymentSettingRepository } = setup();
      const createMsg = { typeUrl: "/create", value: MsgCreateDeployment.fromPartial({}) };
      rpcMessageService.getCreateDeploymentMsg.mockReturnValue(createMsg);

      await service.acceptCreate({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(signerService.assertCanBroadcast).toHaveBeenCalledWith("user-1", [createMsg]);
      expect(signerService.assertCanBroadcast.mock.invocationCallOrder[0]).toBeLessThan(sdlSecretsService.sealForStorage.mock.invocationCallOrder[0]);
      expect(signerService.assertCanBroadcast.mock.invocationCallOrder[0]).toBeLessThan(
        deploymentSettingRepository.upsertDefinition.mock.invocationCallOrder[0]
      );
    });

    it("checks the deposit against the budget of the project it files the deployment in before recording anything", async () => {
      const { service, rpcMessageService, depositLedger, deploymentSettingRepository } = setup({ filingProjectId: "project-1" });
      const createMsg = { typeUrl: "/create", value: MsgCreateDeployment.fromPartial({}) };
      rpcMessageService.getCreateDeploymentMsg.mockReturnValue(createMsg);

      await service.acceptCreate({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(depositLedger.assertWithinBudgets).toHaveBeenCalledWith(wallet.id, [createMsg], { filingProjectId: "project-1" });
      expect(depositLedger.assertWithinBudgets.mock.invocationCallOrder[0]).toBeLessThan(
        deploymentSettingRepository.upsertDefinition.mock.invocationCallOrder[0]
      );
    });

    it("records nothing and signs nothing when the project's budget refuses the create", async () => {
      const { service, depositLedger, deploymentSettingRepository, signerService } = setup();
      depositLedger.assertWithinBudgets.mockRejectedValue(createError(403, "past the budget", { errorCode: "project_budget_exceeded" }));

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS })).rejects.toMatchObject({ status: 403 });

      expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("records nothing and seals nothing when the signer refuses the create", async () => {
      const { service, signerService, sdlSecretsService, deploymentSettingRepository, jobQueueService } = setup();
      signerService.assertCanBroadcast.mockRejectedValue(createError(402, "Not enough balance to cover the deployment deposit."));

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS })).rejects.toMatchObject({ status: 402 });

      expect(sdlSecretsService.sealForStorage).not.toHaveBeenCalled();
      expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("throws 400 when SDL is invalid", async () => {
      const { service, sdlService } = setup();
      sdlService.generateResolvedManifest.mockReturnValue({
        ok: false,
        value: [{ message: "invalid version" }]
      } as any);

      await expect(service.create({ userId: "user-1", sdl: "bad-sdl" })).rejects.toThrow();
    });

    it("throws 400 when a sdl reference cannot be resolved", async () => {
      const { service, sdlService, signerService } = setup();
      sdlService.generateResolvedManifest.mockResolvedValue({
        ok: false,
        value: [{ message: 'no value supplied for SDL Reference "ac-secret://TOKEN"' }]
      } as any);

      await expect(service.create({ userId: "user-1", sdl: "valid-sdl" })).rejects.toMatchObject({ status: 400 });
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("returns the manifest built from the submitted sdl, not the resolved one it hashed", async () => {
      const { service } = setup();

      const result = await service.create({ userId: "user-1", sdl: "valid-sdl" });

      expect(result.manifest).toContain("test-group");
      expect(result.manifest).not.toContain("resolved-group");
    });

    it("applies the trial limits to the manifest it hashes and not to the one it returns", async () => {
      const { service, sdlService, walletReaderService } = setup();
      walletReaderService.getWalletByUserId.mockResolvedValue({ ...wallet, isTrialing: true });

      await service.create({ userId: "user-1", sdl: "valid-sdl" });

      expect(sdlService.generateResolvedManifest).toHaveBeenCalledWith(expect.objectContaining({ isTrialing: true }));
      expect(sdlService.generateManifest).toHaveBeenCalledWith("valid-sdl");
    });

    it("builds the returned manifest before broadcasting, so a document it cannot rebuild costs no deployment on chain", async () => {
      const { service, sdlService, signerService } = setup();
      sdlService.generateManifest.mockResolvedValue({ ok: false, value: [mock<ValidationError>({ message: "unbuildable" })] });

      await expect(service.create({ userId: "user-1", sdl: "valid-sdl" })).rejects.toMatchObject({ status: 400 });

      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("answers 400 in the manifest generator's words before reclaiming, sealing, recording or broadcasting anything", async () => {
      const { service, sdlService, staleDeploymentsCleaner, sdlSecretsService, deploymentSettingRepository, signerService } = setup({ isTrialing: true });
      const refusal = 'memory or storage size "1073741824" must be a number with a unit, such as 512Mi or 1Gi';
      sdlService.generateResolvedManifest.mockResolvedValue({ ok: false, value: [mock<ValidationError>({ message: refusal })] });

      await expect(service.create({ userId: "user-1", sdl: "valid-sdl" })).rejects.toMatchObject({ status: 400, message: `Invalid SDL: ${refusal}` });

      expect(staleDeploymentsCleaner.cleanUpForWallet).not.toHaveBeenCalled();
      expect(sdlSecretsService.sealForStorage).not.toHaveBeenCalled();
      expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("answers 400 before sealing, recording or broadcasting anything when no service exposes a port globally", async () => {
      const { service, sdlService, sdlSecretsService, deploymentSettingRepository, signerService } = setup();
      sdlService.generateResolvedManifest.mockResolvedValue({ ok: true, value: { manifest: INTERNAL_ONLY_MANIFEST, manifestVersion: new Uint8Array(0) } });

      await expect(service.create({ userId: "user-1", sdl: "valid-sdl" })).rejects.toMatchObject({ status: 400, message: NO_GLOBAL_EXPOSURE_REFUSAL });

      expect(sdlSecretsService.sealForStorage).not.toHaveBeenCalled();
      expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("lets a failure to build the manifest that is not about the sdl through unchanged rather than answering 400", async () => {
      const { service, sdlService, signerService } = setup();
      const failure = new Error("secret store unreachable");
      sdlService.generateResolvedManifest.mockRejectedValue(failure);

      await expect(service.create({ userId: "user-1", sdl: "valid-sdl" })).rejects.toBe(failure);

      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("forwards the reclamation block to getCreateDeploymentMsg when the SDL declares it", async () => {
      const { service, sdlService, rpcMessageService } = setup();
      const reclamation = DeploymentReclamation.fromPartial({ minWindow: { seconds: 86400 } });
      const manifest = { ...resolvedManifestValue, reclamation };
      sdlService.generateResolvedManifest.mockReturnValue({ ok: true, value: { manifest, manifestVersion: new Uint8Array(0) } } as any);

      await service.create({ userId: "user-1", sdl: "sdl-with-reclamation" });

      expect(rpcMessageService.getCreateDeploymentMsg).toHaveBeenCalledWith(expect.objectContaining({ reclamation }));
    });

    it("passes reclamation as undefined for an SDL without a reclamation block", async () => {
      const { service, rpcMessageService } = setup();

      await service.create({ userId: "user-1", sdl: "sdl-2.0" });

      expect(rpcMessageService.getCreateDeploymentMsg.mock.calls[0][0].reclamation).toBeUndefined();
    });

    it("records the runtime limit alongside the definition", async () => {
      const { service, deploymentSettingRepository } = setup();
      vi.spyOn(Date, "now").mockReturnValue(1748400000000);

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, runtimeLimitHours: 6 });

      expect(deploymentSettingRepository.upsertDefinition).toHaveBeenCalledWith(expect.objectContaining({ dseq: "1748400000000", runtimeLimitHours: 6 }));
    });

    it("records no runtime limit when none is requested", async () => {
      const { service, deploymentSettingRepository } = setup();

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(deploymentSettingRepository.upsertDefinition).toHaveBeenCalledWith(expect.objectContaining({ runtimeLimitHours: undefined }));
    });

    it("records the sdl and the manifest version it commits on chain", async () => {
      const { service, deploymentSettingRepository } = setup();
      vi.spyOn(Date, "now").mockReturnValue(1748400000000);

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(deploymentSettingRepository.upsertDefinition).toHaveBeenCalledWith({
        userId: wallet.userId,
        dseq: "1748400000000",
        sdl: expect.stringContaining("API_TOKEN="),
        manifestVersion: "BAUG",
        sealedSecrets: null,
        runtimeLimitHours: undefined,
        name: "web"
      });
    });

    it("names the deployment after the services the manifest declares, joined", async () => {
      const { service, deploymentSettingRepository } = setup({ serviceNames: ["db", "web"] });

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(deploymentSettingRepository.upsertDefinition).toHaveBeenCalledWith(expect.objectContaining({ name: "db+web" }));
    });

    it("records the template the request says the sdl came from", async () => {
      const { service, deploymentSettingRepository } = setup();

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, templateId: "akash-network-awesome-akash-sdxl" });

      expect(deploymentSettingRepository.upsertDefinition).toHaveBeenCalledWith(expect.objectContaining({ templateId: "akash-network-awesome-akash-sdxl" }));
    });

    it("records the template version a deployment came from", async () => {
      const { service, deploymentSettingRepository, marketplaceTemplateService, featureFlagsService } = setup();

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, templateVersionId: TEMPLATE_VERSION_ID });

      expect(featureFlagsService.isEnabled).toHaveBeenCalledWith(FeatureFlags.TEMPLATE_MARKETPLACE, { userId: "user-1" });
      expect(marketplaceTemplateService.findDeployableVersion).toHaveBeenCalledWith(TEMPLATE_VERSION_ID);
      expect(deploymentSettingRepository.upsertDefinition).toHaveBeenCalledWith(
        expect.objectContaining({ templateId: undefined, templateVersionId: TEMPLATE_VERSION_ID })
      );
    });

    it("ignores the template version while template_marketplace is off", async () => {
      const { service, deploymentSettingRepository, marketplaceTemplateService, signerService } = setup({ isTemplateMarketplaceOn: false });

      await service.create({
        userId: "user-1",
        sdl: SDL_WITH_SECRETS,
        templateId: "akash-network-awesome-akash-sdxl",
        templateVersionId: TEMPLATE_VERSION_ID
      });

      expect(marketplaceTemplateService.findDeployableVersion).not.toHaveBeenCalled();
      expect(deploymentSettingRepository.upsertDefinition).toHaveBeenCalledWith(
        expect.objectContaining({ templateId: "akash-network-awesome-akash-sdxl", templateVersionId: undefined })
      );
      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledTimes(1);
    });

    it("refuses a template version alongside a gallery template id", async () => {
      const { service, deploymentSettingRepository, marketplaceTemplateService, signerService } = setup();

      await expect(
        service.create({
          userId: "user-1",
          sdl: SDL_WITH_SECRETS,
          templateId: "akash-network-awesome-akash-sdxl",
          templateVersionId: TEMPLATE_VERSION_ID
        })
      ).rejects.toMatchObject({ status: 400, message: "Name either templateId or templateVersionId, not both" });

      expect(marketplaceTemplateService.findDeployableVersion).not.toHaveBeenCalled();
      expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
      expect(signerService.assertCanBroadcast).not.toHaveBeenCalled();
    });

    it("refuses a version the caller may not deploy before anything is recorded", async () => {
      const { service, deploymentSettingRepository, marketplaceTemplateService, signerService, sdlSecretsService, jobQueueService } = setup();
      marketplaceTemplateService.findDeployableVersion.mockRejectedValue(createError(404, "Template version not found"));

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, templateVersionId: TEMPLATE_VERSION_ID })).rejects.toMatchObject({
        status: 404,
        message: "Template version not found"
      });

      expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(sdlSecretsService.sealForStorage).not.toHaveBeenCalled();
      expect(signerService.assertCanBroadcast).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("keeps the name the request supplied rather than deriving one", async () => {
      const { service, deploymentSettingRepository } = setup({ serviceNames: ["db", "web"] });

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, name: "checkout stack" });

      expect(deploymentSettingRepository.upsertDefinition).toHaveBeenCalledWith(expect.objectContaining({ name: "checkout stack" }));
    });

    it("passes the seal and the sdl exactly as they arrived to the intake", async () => {
      const { service, sdlSecretsService } = setup();

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, sealedSecrets: SEAL });

      expect(sdlSecretsService.receive).toHaveBeenCalledWith({ sdl: parsedSdlValue, rawSdl: SDL_WITH_SECRETS, sealedSecrets: SEAL, inherited: {} });
    });

    it("resolves the manifest from the values the intake handed back", async () => {
      const received = { TOKEN: "resolved" };
      const { service, sdlService } = setup({ received });

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, sealedSecrets: SEAL });

      expect(sdlService.generateResolvedManifest).toHaveBeenCalledWith(expect.objectContaining({ secrets: received }));
    });

    it("seals what the client supplied together with the credentials it took out itself, against the dseq it just minted", async () => {
      const { service, sdlSecretsService } = setup({ received: { TOKEN: "resolved" } });
      vi.spyOn(Date, "now").mockReturnValue(1748400000000);

      await service.create({ userId: "user-1", sdl: SDL_REFERENCING_A_SUPPLIED_VALUE, sealedSecrets: SEAL });

      expect(sdlSecretsService.sealForStorage).toHaveBeenCalledWith({
        userId: wallet.userId,
        teamId: null,
        dseq: "1748400000000",
        secrets: { TOKEN: "resolved", s0_c_username: REGISTRY_USERNAME, s0_c_password: REGISTRY_PASSWORD }
      });
    });

    it("seals every env value as well when no seal said which of them are secret", async () => {
      const { service, sdlSecretsService } = setup();

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(sdlSecretsService.sealForStorage).toHaveBeenCalledWith(
        expect.objectContaining({ secrets: { s0_e0: ENV_VALUE, s0_c_username: REGISTRY_USERNAME, s0_c_password: REGISTRY_PASSWORD } })
      );
    });

    it("refuses a supplied name the console derives for the same deployment, before minting a dseq", async () => {
      const { service, deploymentSettingRepository, signerService } = setup({ received: { s0_c_password: "resolved" } });
      const dateNow = vi.spyOn(Date, "now");

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, sealedSecrets: SEAL })).rejects.toMatchObject({
        status: 400,
        message: expect.stringContaining("s0_c_password")
      });

      expect(dateNow).not.toHaveBeenCalled();
      expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("records the sealed token in the same write as the sdl it belongs to", async () => {
      const { service, deploymentSettingRepository } = setup({ sealedSecrets: SEALED_TOKEN });

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, sealedSecrets: SEAL });

      expect(deploymentSettingRepository.upsertDefinition).toHaveBeenCalledWith(
        expect.objectContaining({ sealedSecrets: SEALED_TOKEN, sdl: expect.stringContaining(`API_TOKEN=${ENV_VALUE}`) })
      );
    });

    it("states an absent token rather than leaving it unnamed, so a retry cannot inherit one", async () => {
      const { service, deploymentSettingRepository } = setup({ sealedSecrets: null });

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(deploymentSettingRepository.upsertDefinition).toHaveBeenCalledWith(expect.objectContaining({ sealedSecrets: null }));
    });

    it("seals once for the whole create", async () => {
      const received = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`SECRET_${index}`, "value"]));
      const { service, sdlSecretsService } = setup({ received });

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, sealedSecrets: SEAL });

      expect(sdlSecretsService.sealForStorage).toHaveBeenCalledOnce();
    });

    it("seals only after the manifest the chain commits to has been hashed", async () => {
      const order: string[] = [];
      const { service, sdlService, sdlSecretsService } = setup();
      sdlService.generateResolvedManifest.mockImplementation(async () => {
        order.push("resolve");
        return { ok: true, value: { manifest: resolvedManifestValue, manifestVersion: new Uint8Array([4, 5, 6]) } } as any;
      });
      sdlSecretsService.sealForStorage.mockImplementation(async () => {
        order.push("seal");
        return SEALED_TOKEN;
      });

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, sealedSecrets: SEAL });

      expect(order).toEqual(["resolve", "seal"]);
    });

    it("seals before the record and its compensation are written", async () => {
      const order: string[] = [];
      const { service, sdlSecretsService, txService } = setup();
      sdlSecretsService.sealForStorage.mockImplementation(async () => {
        order.push("seal");
        return SEALED_TOKEN;
      });
      txService.transaction.mockImplementation(async cb => {
        order.push("transaction");
        return await cb();
      });

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, sealedSecrets: SEAL });

      expect(order).toEqual(["seal", "transaction"]);
    });

    it("takes no value out of an sdl whose anchors expand it past the largest submittable sdl", async () => {
      const { service, walletReaderService, sdlSecretsDerivationService, logger } = setup();
      const derive = vi.spyOn(sdlSecretsDerivationService, "derive");

      await expect(service.create({ userId: "user-1", sdl: SDL_ALIASING_ONE_SCALAR })).rejects.toMatchObject({
        status: 400,
        refusal: "expands-too-large",
        message: EXPANDED_SDL_TOO_LARGE_MESSAGE
      });

      expect(derive).not.toHaveBeenCalled();
      expect(walletReaderService.getWalletByUserId).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ event: "DEPLOYMENT_SDL_EXPANDS_TOO_LARGE", length: SDL_ALIASING_ONE_SCALAR.length, maxLength: MAX_SUBMITTED_SDL_LENGTH })
      );
    });

    it("refuses an sdl too large to store before reading the wallet or opening the seal", async () => {
      const { service, walletReaderService, sdlSecretsService, sdlService } = setup();

      await expect(
        service.create({
          userId: "user-1",
          sdl: sdlAround(`    args:\n${Array.from({ length: 40 }, () => `      - ${ALIASED_FILLER}`).join("\n")}\n`)
        })
      ).rejects.toMatchObject({ status: 400 });

      expect(walletReaderService.getWalletByUserId).not.toHaveBeenCalled();
      expect(sdlService.generateManifest).not.toHaveBeenCalled();
      expect(sdlSecretsService.receive).not.toHaveBeenCalled();
    });

    it("opens no seal, seals nothing and writes no data key for a request whose sdl it refuses", async () => {
      const { service, sdlSecretsService, deploymentSettingRepository } = setup();

      await expect(service.create({ userId: "user-1", sdl: SDL_ALIASING_ONE_SCALAR, sealedSecrets: SEAL })).rejects.toMatchObject({ status: 400 });

      expect(sdlSecretsService.receive).not.toHaveBeenCalled();
      expect(sdlSecretsService.sealForStorage).not.toHaveBeenCalled();
      expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
    });

    it("mints no dseq for a request the intake refuses", async () => {
      const { service, sdlSecretsService } = setup();
      sdlSecretsService.receive.mockResolvedValue({ ok: false, value: [{ message: "no value supplied" } as any] });
      const now = vi.spyOn(Date, "now");

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS })).rejects.toMatchObject({ status: 400 });

      expect(now).not.toHaveBeenCalled();
    });

    it("names what the intake refused in the 400 it answers", async () => {
      const { service, sdlSecretsService } = setup();
      sdlSecretsService.receive.mockResolvedValue({
        ok: false,
        value: [{ message: 'a value was supplied for "TYPOED" but no service\'s SDL references it' } as any]
      });

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, sealedSecrets: SEAL })).rejects.toMatchObject({
        status: 400,
        message: 'Invalid SDL: a value was supplied for "TYPOED" but no service\'s SDL references it'
      });
    });

    it("records nothing, seals nothing and broadcasts nothing for a request the intake refuses", async () => {
      const { service, sdlSecretsService, deploymentSettingRepository, signerService, txService } = setup();
      sdlSecretsService.receive.mockResolvedValue({ ok: false, value: [{ message: "no value supplied" } as any] });

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS })).rejects.toThrow();

      expect(sdlSecretsService.sealForStorage).not.toHaveBeenCalled();
      expect(txService.transaction).not.toHaveBeenCalled();
      expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("records nothing and broadcasts nothing for a seal the intake throws on", async () => {
      const { service, sdlSecretsService, deploymentSettingRepository, signerService } = setup();
      sdlSecretsService.receive.mockRejectedValue(createError(400, "At most 100 secrets may be supplied for one deployment"));

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, sealedSecrets: SEAL })).rejects.toMatchObject({ status: 400 });

      expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("answers 400 for an sdl the intake cannot be handed because it does not parse", async () => {
      const { service, sdlService, sdlSecretsService } = setup();
      sdlService.parse.mockReturnValue({ ok: false, value: [{ message: "bad indentation" }] } as any);

      await expect(service.create({ userId: "user-1", sdl: "bad-sdl" })).rejects.toMatchObject({
        status: 400,
        message: "Invalid SDL: bad indentation"
      });
      expect(sdlSecretsService.receive).not.toHaveBeenCalled();
    });

    it("says nothing about a supplied value in what it logs", async () => {
      const { service, logger } = setup({ received: { TOKEN: ENV_VALUE } });

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, sealedSecrets: SEAL });

      expect(loggedTextOf(logger)).not.toContain(ENV_VALUE);
    });

    it("says whether a token was written rather than what it was when persistence fails", async () => {
      const { service, deploymentSettingRepository, logger } = setup({ sealedSecrets: SEALED_TOKEN });
      deploymentSettingRepository.upsertDefinition.mockRejectedValue(new Error("write failed"));

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, sealedSecrets: SEAL })).rejects.toThrow();

      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_DEFINITION_PERSISTENCE_FAILED", hasSealedSecrets: true }));
      expect(loggedTextOf(logger)).not.toContain(SEALED_TOKEN);
    });

    it("records an sdl carrying none of the submitted env values when no seal said which of them are secret", async () => {
      const { service, deploymentSettingRepository } = setup();

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(recordedSdlOf(deploymentSettingRepository)).toContain("API_TOKEN=");
      expect(recordedSdlOf(deploymentSettingRepository)).not.toContain(ENV_VALUE);
    });

    it("records the submitted env value as it arrived once a seal has said which values are secret", async () => {
      const { service, deploymentSettingRepository } = setup();

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, sealedSecrets: SEAL });

      expect(recordedSdlOf(deploymentSettingRepository)).toContain(`API_TOKEN=${ENV_VALUE}`);
    });

    it("records a variable named in secretEnv as a reference and every other env value as it arrived", async () => {
      const { service, deploymentSettingRepository } = setup();

      await service.create({ userId: "user-1", sdl: SDL_WITH_A_SECRET_AND_A_READABLE_ENV_VALUE, secretEnv: ["API_TOKEN"] });

      expect(recordedSdlOf(deploymentSettingRepository)).toContain("API_TOKEN=ac-secret://s0_e0");
      expect(recordedSdlOf(deploymentSettingRepository)).toContain(`LOG_LEVEL=${READABLE_ENV_VALUE}`);
    });

    it("seals the value of the variable named in secretEnv and no other env value", async () => {
      const { service, storedSecrets } = setup();

      await service.create({ userId: "user-1", sdl: SDL_WITH_A_SECRET_AND_A_READABLE_ENV_VALUE, secretEnv: ["API_TOKEN"] });

      expect(storedSecrets()).toEqual({ s0_e0: ENV_VALUE });
    });

    it("records every env value as it arrived when secretEnv names none, sealing the registry credentials alone", async () => {
      const { service, deploymentSettingRepository, storedSecrets } = setup();

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, secretEnv: [] });

      expect(recordedSdlOf(deploymentSettingRepository)).toContain(`API_TOKEN=${ENV_VALUE}`);
      expect(storedSecrets()).toEqual({ s0_c_username: REGISTRY_USERNAME, s0_c_password: REGISTRY_PASSWORD });
    });

    it("seals a variable named in secretEnv even when a seal arrives beside it", async () => {
      const { service, deploymentSettingRepository } = setup();

      await service.create({
        userId: "user-1",
        sdl: SDL_WITH_A_SECRET_AND_A_READABLE_ENV_VALUE,
        secretEnv: ["API_TOKEN"],
        sealedSecrets: SEAL
      });

      expect(recordedSdlOf(deploymentSettingRepository)).not.toContain(ENV_VALUE);
      expect(recordedSdlOf(deploymentSettingRepository)).toContain(`LOG_LEVEL=${READABLE_ENV_VALUE}`);
    });

    it("answers 400 for a variable named in secretEnv that no service sets, recording and broadcasting nothing", async () => {
      const { service, deploymentSettingRepository, signerService } = setup();

      await expect(
        service.create({ userId: "user-1", sdl: SDL_WITH_A_SECRET_AND_A_READABLE_ENV_VALUE, secretEnv: ["API_TOKEN", "API_TOKN"] })
      ).rejects.toMatchObject({
        status: 400,
        message: '"API_TOKN" is listed in secretEnv, but the request sets no environment variable of that name'
      });

      expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("echoes no more of an unset secretEnv name than the error handler may log", async () => {
      const { service } = setup();
      const unsetVariable = "V".repeat(MAX_ECHOED_REFERENCE_LENGTH + 1);

      const thrown = await service.create({ userId: "user-1", sdl: SDL_WITHOUT_SECRETS, secretEnv: [unsetVariable] }).catch(error => error);

      expect(thrown.message).toContain(`"${"V".repeat(MAX_ECHOED_REFERENCE_LENGTH)}" is listed in secretEnv`);
    });

    it.each([
      { named: "no seal", sealedSecrets: undefined },
      { named: "a seal", sealedSecrets: SEAL }
    ])("records an sdl carrying none of the submitted registry credentials, given $named", async ({ sealedSecrets }) => {
      const { service, deploymentSettingRepository } = setup();

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, sealedSecrets });

      expect(recordedSdlOf(deploymentSettingRepository)).not.toContain(REGISTRY_PASSWORD);
    });

    it("says nothing of the values it stores when persistence fails", async () => {
      const { service, deploymentSettingRepository, logger } = setup();
      deploymentSettingRepository.upsertDefinition.mockRejectedValue(new Error("write failed"));

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, sealedSecrets: SEAL })).rejects.toThrow();

      expect(recordedSdlOf(deploymentSettingRepository)).toContain(`API_TOKEN=${ENV_VALUE}`);
      expect(loggedTextOf(logger)).not.toContain(ENV_VALUE);
    });

    it("says nothing of the values it would have stored when the sdl is too large to keep", async () => {
      const { service, logger } = setup();

      const thrown = await service.create({ userId: "user-1", sdl: SDL_TOO_LONG_ONCE_VALUES_ARE_KEPT, sealedSecrets: SEAL }).catch(error => error);

      expect(thrown).toMatchObject({ status: 400 });
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_SDL_TOO_LARGE", maxLength: SDL_MAX_LENGTH }));
      expect(loggedTextOf(logger)).not.toContain(ENV_VALUE);
      expect(thrownTextOf(thrown)).not.toContain(ENV_VALUE);
    });

    it("names the position it stopped parsing at, in numbers, carrying no text of the document", async () => {
      const { service, logger } = setup();

      const thrown = await service.create({ userId: "user-1", sdl: MALFORMED_SDL_CARRYING_A_VALUE, sealedSecrets: SEAL }).catch(error => error);

      expect(thrown).toMatchObject({ status: 400, message: "SDL is not valid YAML: line 7, column 6" });
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_SDL_UNPARSEABLE", line: 7, column: 6 }));
      expect(thrownTextOf(thrown)).not.toContain(MALFORMED_SDL_VALUE);
      expect(thrownTextOf(thrown)).not.toContain("LEAKED");
      expect(loggedTextOf(logger)).not.toContain("LEAKED");
    });

    it("refuses an sdl that is not yaml as unparseable rather than as too large", async () => {
      const { service, logger } = setup();

      const thrown = await service.create({ userId: "user-1", sdl: MALFORMED_SDL_CARRYING_A_VALUE, sealedSecrets: SEAL }).catch(error => error);

      expect(thrown).toMatchObject({ status: 400, message: expect.stringContaining("SDL is not valid YAML") });
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_SDL_UNPARSEABLE" }));
    });

    it("says nothing of the document a parse error quoted, in what it throws or what it logs", async () => {
      const { service, logger } = setup();

      const thrown = await service.create({ userId: "user-1", sdl: MALFORMED_SDL_CARRYING_A_VALUE, sealedSecrets: SEAL }).catch(error => error);

      expect(thrownTextOf(thrown)).not.toContain(MALFORMED_SDL_VALUE);
      expect(thrownTextOf(thrown)).not.toContain("LEAKED");
      expect(loggedTextOf(logger)).not.toContain(MALFORMED_SDL_VALUE);
      expect(loggedTextOf(logger)).not.toContain("LEAKED");
    });

    it("still stores an sdl too long to keep the values of, when no seal said which of them are secret", async () => {
      const { service, deploymentSettingRepository } = setup();

      await service.create({ userId: "user-1", sdl: SDL_TOO_LONG_ONCE_VALUES_ARE_KEPT });

      expect(recordedSdlOf(deploymentSettingRepository)).not.toContain(ENV_VALUE);
    });

    it("records the definition before broadcasting the create tx", async () => {
      const { service, signerService, deploymentSettingRepository } = setup();

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(deploymentSettingRepository.upsertDefinition.mock.invocationCallOrder[0]).toBeLessThan(
        signerService.executeDecodedTxByUserWallet.mock.invocationCallOrder[0]
      );
    });

    it("enqueues a compensation for the definition it records", async () => {
      const { service, jobQueueService } = setup();
      vi.spyOn(Date, "now").mockReturnValue(1748400000000);

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(jobQueueService.enqueue).toHaveBeenCalledWith(
        new DeleteUnbackedDeploymentSetting({ deploymentSettingId: DEPLOYMENT_SETTING_ID, owner: wallet.address, dseq: "1748400000000" }),
        expect.objectContaining({ singletonKey: "deleteUnbackedDeploymentSetting.user-1.1748400000000" })
      );
    });

    it("records nothing and enqueues nothing outside the transaction that has to carry both", async () => {
      const { service, deploymentSettingRepository, jobQueueService } = setup({ transactionRuns: false });

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("holds the compensation back by the grace a create is given to reach the chain", async () => {
      const { service, jobQueueService } = setup();
      vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00.000Z") });

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(jobQueueService.enqueue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ startAfter: "2026-01-01T01:00:00.000Z" }));
    });

    it("gives the compensation a retry horizon that outlasts a chain-node outage", async () => {
      const { service, jobQueueService } = setup();

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(jobQueueService.enqueue).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          retryLimit: RETRY_LIMIT,
          retryBackoff: true,
          retryDelay: RETRY_DELAY_IN_SEC,
          retryDelayMax: RETRY_DELAY_MAX_IN_MIN * 60
        })
      );
    });

    it("goes on with the create when the queue refused the compensation because one is already waiting for the row", async () => {
      const { service, signerService, logger } = setup({ compensationEnqueued: false, compensationWaiting: true });
      vi.spyOn(Date, "now").mockReturnValue(1748400000000);

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS })).resolves.toMatchObject({ dseq: "1748400000000" });

      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ event: "UNBACKED_DEPLOYMENT_SETTING_COMPENSATION_ALREADY_WAITING", dseq: "1748400000000" })
      );
    });

    it("asks for a compensation still waiting under the key the create would have enqueued, and not due before the signer could have given up", async () => {
      const { service, jobQueueService } = setup({ compensationEnqueued: false, compensationWaiting: true });
      vi.spyOn(Date, "now").mockReturnValue(1748400000000);

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(jobQueueService.hasWaitingSingleton).toHaveBeenCalledWith({
        name: DeleteUnbackedDeploymentSetting[JOB_NAME],
        singletonKey: "deleteUnbackedDeploymentSetting.user-1.1748400000000",
        notDueBefore: new Date(1748400000000 + SIGNER_REQUEST_TIMEOUT_MS)
      });
    });

    it("refuses the create when the queue accepted no compensation and none is still waiting for the row", async () => {
      const { service } = setup({ compensationEnqueued: false });

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS })).rejects.toThrow(/without a compensation/);
    });

    it("broadcasts nothing when the queue accepted no compensation", async () => {
      const { service, signerService } = setup({ compensationEnqueued: false });

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS })).rejects.toThrow();

      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("cancels the compensation once the create tx is broadcast", async () => {
      const { service, jobQueueService } = setup();
      vi.spyOn(Date, "now").mockReturnValue(1748400000000);

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(jobQueueService.cancelCreatedBy).toHaveBeenCalledWith({
        name: DeleteUnbackedDeploymentSetting[JOB_NAME],
        singletonKey: "deleteUnbackedDeploymentSetting.user-1.1748400000000"
      });
    });

    it("cancels the compensation no earlier than the broadcast that makes it unnecessary", async () => {
      const { service, signerService, jobQueueService } = setup();

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(signerService.executeDecodedTxByUserWallet.mock.invocationCallOrder[0]).toBeLessThan(jobQueueService.cancelCreatedBy.mock.invocationCallOrder[0]);
    });

    it("leaves the compensation in place when the create tx fails to broadcast", async () => {
      const { service, signerService, jobQueueService } = setup();
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(new Error("tx failed"));

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS })).rejects.toThrow("tx failed");

      expect(jobQueueService.cancelCreatedBy).not.toHaveBeenCalled();
    });

    it("still returns the deployment it created when the compensation cannot be cancelled", async () => {
      const { service, jobQueueService, logger } = setup();
      jobQueueService.cancelCreatedBy.mockRejectedValue(new Error("queue down"));
      vi.spyOn(Date, "now").mockReturnValue(1748400000000);

      const result = await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(result.dseq).toBe("1748400000000");
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ event: "UNBACKED_DEPLOYMENT_SETTING_COMPENSATION_CANCEL_FAILED", userId: "user-1", dseq: "1748400000000" })
      );
    });

    it("resolves the project the request names", async () => {
      const { service, deploymentProjectService } = setup();

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, projectId: PROJECT_ID });

      expect(deploymentProjectService.resolveFilingProject).toHaveBeenCalledWith(PROJECT_ID);
    });

    it("files the definition into the resolved project, held for the transaction that records it", async () => {
      const { service, deploymentProjectService, deploymentSettingRepository, txService } = setup({ filingProjectId: PROJECT_ID });

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(deploymentProjectService.holdFilingProject).toHaveBeenCalledWith(PROJECT_ID);
      expect(deploymentSettingRepository.upsertDefinition).toHaveBeenCalledWith(expect.objectContaining({ projectId: PROJECT_ID }));
      expect(txService.transaction.mock.invocationCallOrder[0]).toBeLessThan(deploymentProjectService.holdFilingProject.mock.invocationCallOrder[0]);
      expect(deploymentProjectService.holdFilingProject.mock.invocationCallOrder[0]).toBeLessThan(
        deploymentSettingRepository.upsertDefinition.mock.invocationCallOrder[0]
      );
    });

    it("holds no project when none was resolved", async () => {
      const { service, deploymentProjectService, deploymentSettingRepository } = setup();

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(deploymentProjectService.holdFilingProject).not.toHaveBeenCalled();
      expect(deploymentSettingRepository.upsertDefinition).toHaveBeenCalledWith(expect.objectContaining({ projectId: undefined }));
    });

    it("records nothing, seals nothing and broadcasts nothing when the project cannot be filed into", async () => {
      const { service, deploymentProjectService, deploymentSettingRepository, sdlSecretsService, signerService } = setup();
      deploymentProjectService.resolveFilingProject.mockRejectedValue(createError(404, "Project not found"));

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, projectId: PROJECT_ID })).rejects.toMatchObject({ status: 404 });

      expect(sdlSecretsService.sealForStorage).not.toHaveBeenCalled();
      expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("broadcasts nothing when the project was deleted before the definition could be filed into it", async () => {
      const { service, deploymentProjectService, deploymentSettingRepository, signerService } = setup({ filingProjectId: PROJECT_ID });
      deploymentProjectService.holdFilingProject.mockRejectedValue(createError(404, "Project not found"));

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS })).rejects.toMatchObject({ status: 404 });

      expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("files the created deployment in the organization feed once it is broadcast", async () => {
      const { service, signerService, deploymentOrganizationActivityService } = setup();
      vi.spyOn(Date, "now").mockReturnValue(1748400000000);

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(deploymentOrganizationActivityService.recordCreated).toHaveBeenCalledWith({ wallet, dseq: "1748400000000" }, "user-1");
      expect(signerService.executeDecodedTxByUserWallet.mock.invocationCallOrder[0]).toBeLessThan(
        deploymentOrganizationActivityService.recordCreated.mock.invocationCallOrder[0]
      );
    });

    it("files nothing in the organization feed when the create tx fails to broadcast", async () => {
      const { service, signerService, deploymentOrganizationActivityService } = setup();
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(new Error("tx failed"));

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS })).rejects.toThrow("tx failed");

      expect(deploymentOrganizationActivityService.recordCreated).not.toHaveBeenCalled();
    });

    it("answers with the deployment when the chain refuses the create as one that already exists at the recorded version", async () => {
      const { service, signerService } = setup({ onChainVersion: RECORDED_VERSION });
      vi.spyOn(Date, "now").mockReturnValue(Number(ACCEPTED_DSEQ));
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(deploymentExistsError());

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS })).resolves.toEqual({
        dseq: ACCEPTED_DSEQ,
        manifest: expect.stringContaining("test-group"),
        signTx: ADOPTED_TX
      });
    });

    it("keeps the recorded definition when the create tx fails to broadcast", async () => {
      const { service, signerService, deploymentSettingRepository } = setup();
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(new Error("tx failed"));

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, runtimeLimitHours: 6 })).rejects.toThrow("tx failed");

      expect(deploymentSettingRepository.upsertDefinition).toHaveBeenCalledTimes(1);
    });

    it("broadcasts nothing when the definition cannot be recorded", async () => {
      const { service, signerService, deploymentSettingRepository } = setup();
      deploymentSettingRepository.upsertDefinition.mockRejectedValue(new Error("db down"));

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS })).rejects.toThrow("db down");

      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("reports a failure to record the definition without logging the sdl", async () => {
      const { service, deploymentSettingRepository, logger } = setup();
      deploymentSettingRepository.upsertDefinition.mockRejectedValue(new Error("db down"));

      await expect(service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS, runtimeLimitHours: 6 })).rejects.toThrow("db down");

      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_DEFINITION_PERSISTENCE_FAILED", runtimeLimitHours: 6 }));
      expect(loggedTextOf(logger)).not.toContain("API_TOKEN");
    });

    it("rejects an sdl the exact serialized length puts past the maximum", async () => {
      const { service } = setup();

      await expect(service.create({ userId: "user-1", sdl: SDL_TOO_LONG_WITHOUT_ALIASES })).rejects.toMatchObject({ status: 400 });
    });

    it("rejects an sdl whose aliased scalar the estimate puts past the maximum", async () => {
      const { service } = setup();

      await expect(service.create({ userId: "user-1", sdl: SDL_ALIASING_ONE_SCALAR })).rejects.toMatchObject({ status: 400 });
    });

    it("rejects an sdl whose aliases form a doubling graph, without stalling on it", async () => {
      const { service } = setup();

      await expect(service.create({ userId: "user-1", sdl: SDL_ALIASING_A_DAG })).rejects.toMatchObject({ status: 400 });
    }, 5000);

    it("records nothing for an sdl it rejects", async () => {
      const { service, deploymentSettingRepository } = setup();

      await expect(service.create({ userId: "user-1", sdl: SDL_ALIASING_ONE_SCALAR })).rejects.toThrow();

      expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
    });

    it("broadcasts nothing for an sdl it rejects", async () => {
      const { service, signerService } = setup();

      await expect(service.create({ userId: "user-1", sdl: SDL_ALIASING_ONE_SCALAR })).rejects.toThrow();

      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("says nothing about the sdl beyond its length when rejecting it", async () => {
      const { service, logger } = setup();

      const rejection = (await service.create({ userId: "user-1", sdl: SDL_ALIASING_ONE_SCALAR }).catch((error: Error) => error)) as Error;

      expect(rejection.message).not.toContain(ALIASED_FILLER);
      expect(rejection.message).not.toContain("payload");
      expect(rejection.message).toBe(EXPANDED_SDL_TOO_LARGE_MESSAGE);
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_SDL_EXPANDS_TOO_LARGE", maxLength: MAX_SUBMITTED_SDL_LENGTH }));
      expect(loggedTextOf(logger)).not.toContain(ALIASED_FILLER);
    });

    it("never hands the sdl to the logger on a successful create", async () => {
      const { service, logger } = setup();

      await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(loggedTextOf(logger)).not.toContain("API_TOKEN");
    });

    it("reclaims a trial wallet's orphans before asking whether the create can be broadcast, so the freed allowance counts", async () => {
      const { service, staleDeploymentsCleaner, signerService, walletReaderService } = setup();
      walletReaderService.getWalletByUserId.mockResolvedValue({ ...wallet, isTrialing: true });

      await service.create({ userId: "user-1", sdl: "valid-sdl" });

      expect(staleDeploymentsCleaner.cleanUpForWallet.mock.invocationCallOrder[0]).toBeLessThan(signerService.assertCanBroadcast.mock.invocationCallOrder[0]);
    });

    it("reclaims trial orphans with age 0 before signing the create when the wallet is trialing", async () => {
      const { service, staleDeploymentsCleaner, signerService, walletReaderService } = setup();
      walletReaderService.getWalletByUserId.mockResolvedValue({ ...wallet, isTrialing: true });

      await service.create({ userId: "user-1", sdl: "valid-sdl" });

      expect(staleDeploymentsCleaner.cleanUpForWallet).toHaveBeenCalledWith(expect.objectContaining({ id: wallet.id, address: wallet.address }), 0);
      expect(staleDeploymentsCleaner.cleanUpForWallet.mock.invocationCallOrder[0]).toBeLessThan(
        signerService.executeDecodedTxByUserWallet.mock.invocationCallOrder[0]
      );
    });

    it("does not reclaim orphans for a non-trial create", async () => {
      const { service, staleDeploymentsCleaner } = setup();

      await service.create({ userId: "user-1", sdl: "valid-sdl" });

      expect(staleDeploymentsCleaner.cleanUpForWallet).not.toHaveBeenCalled();
    });

    it("still creates the deployment when the orphan cleanup fails", async () => {
      const { service, staleDeploymentsCleaner, signerService, walletReaderService } = setup();
      walletReaderService.getWalletByUserId.mockResolvedValue({ ...wallet, isTrialing: true });
      staleDeploymentsCleaner.cleanUpForWallet.mockRejectedValue(new Error("cleanup boom"));

      const result = await service.create({ userId: "user-1", sdl: "valid-sdl" });

      expect(result.dseq).toBeDefined();
      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalled();
    });

    it("uses the configured default deposit", async () => {
      const { service, rpcMessageService } = setup({ defaultDeposit: 1.25 });

      await service.create({ userId: "user-1", sdl: "valid-sdl" });

      expect(rpcMessageService.getCreateDeploymentMsg).toHaveBeenCalledWith(expect.objectContaining({ amount: 1_250_000 }));
    });

    it("does not reclaim trial orphans when an oversized sdl will reject the create", async () => {
      const { service, staleDeploymentsCleaner, walletReaderService } = setup();
      walletReaderService.getWalletByUserId.mockResolvedValue({ ...wallet, isTrialing: true });

      await expect(service.create({ userId: "user-1", sdl: SDL_ALIASING_ONE_SCALAR })).rejects.toMatchObject({ status: 400 });
      expect(staleDeploymentsCleaner.cleanUpForWallet).not.toHaveBeenCalled();
    });

    describe("values inherited from another deployment", () => {
      it("seals what the source deployment held, against the dseq it just minted", async () => {
        const carried = { API_TOKEN: faker.string.alphanumeric(24), DATABASE_URL: faker.internet.url() };
        const { service, sdlSecretsService } = setup({ inherited: carried });
        vi.spyOn(Date, "now").mockReturnValue(1748400000000);

        await service.create({ userId: "user-1", sdl: SDL_OF_A_REDEPLOY, inheritSecretsFrom: SOURCE_DSEQ });

        expect(sdlSecretsService.sealForStorage).toHaveBeenCalledWith({ userId: wallet.userId, teamId: null, dseq: "1748400000000", secrets: carried });
      });

      it("looks the source up through the caller's wallet", async () => {
        const { service, sdlSecretsInheritanceService } = setup({ inherited: { API_TOKEN: "a", DATABASE_URL: "b" } });

        await service.create({ userId: "user-1", sdl: SDL_OF_A_REDEPLOY, inheritSecretsFrom: SOURCE_DSEQ });

        expect(sdlSecretsInheritanceService.open).toHaveBeenCalledWith({ wallet, dseq: SOURCE_DSEQ });
      });

      it("looks an organization's source up through the organization's wallet", async () => {
        const { service, sdlSecretsInheritanceService, walletReaderService } = setup({ inherited: { API_TOKEN: "a", DATABASE_URL: "b" } });
        const organizationWallet = { ...wallet, userId: null, organizationId: "organization-1" };
        walletReaderService.getWalletByUserId.mockResolvedValue(organizationWallet);

        await service.create({ userId: "user-1", sdl: SDL_OF_A_REDEPLOY, inheritSecretsFrom: SOURCE_DSEQ });

        expect(sdlSecretsInheritanceService.open).toHaveBeenCalledWith({ wallet: organizationWallet, dseq: SOURCE_DSEQ });
      });

      it("consults no source when the request names none", async () => {
        const { service, sdlSecretsInheritanceService } = setup();

        await service.create({ userId: "user-1", sdl: SDL_WITH_SECRETS });

        expect(sdlSecretsInheritanceService.open).not.toHaveBeenCalled();
      });

      it("stores none of the source's values the new sdl does not reference", async () => {
        const spare = faker.string.alphanumeric(24);
        const { service, storedSecrets } = setup({ inherited: { API_TOKEN: "a", DATABASE_URL: "b", SPARE: spare } });

        await service.create({ userId: "user-1", sdl: SDL_OF_A_REDEPLOY, inheritSecretsFrom: SOURCE_DSEQ });

        expect(storedSecrets()).toEqual({ API_TOKEN: "a", DATABASE_URL: "b" });
      });

      it("prefers an explicitly supplied value to the inherited one of the same name", async () => {
        const replaced = faker.internet.url();
        const { service, storedSecrets } = setup({ inherited: { API_TOKEN: "a", DATABASE_URL: "stale" }, received: { DATABASE_URL: replaced } });

        await service.create({ userId: "user-1", sdl: SDL_OF_A_REDEPLOY, sealedSecrets: CLIENT_SEAL, inheritSecretsFrom: SOURCE_DSEQ });

        expect(storedSecrets()).toEqual({ API_TOKEN: "a", DATABASE_URL: replaced });
      });

      it("prefers a value the document itself gave up to an inherited name that collides with it", async () => {
        const { service, storedSecrets } = setup({ inherited: { API_TOKEN: "a", s0_e1: "stale" } });

        await service.create({ userId: "user-1", sdl: SDL_OF_A_REDEPLOY_WITH_PLAINTEXT, inheritSecretsFrom: SOURCE_DSEQ });

        expect(storedSecrets()).toEqual({ API_TOKEN: "a", s0_e1: ENV_VALUE });
      });

      it("resolves the submitted document against what it inherited as well as what was supplied", async () => {
        const replaced = faker.internet.url();
        const { service, sdlService } = setup({ inherited: { API_TOKEN: "a", DATABASE_URL: "stale" }, received: { DATABASE_URL: replaced } });

        await service.create({ userId: "user-1", sdl: SDL_OF_A_REDEPLOY, sealedSecrets: CLIENT_SEAL, inheritSecretsFrom: SOURCE_DSEQ });

        expect(sdlService.generateResolvedManifest).toHaveBeenCalledWith(expect.objectContaining({ secrets: { API_TOKEN: "a", DATABASE_URL: replaced } }));
      });

      it("hands the inherited set to the intake, so a reference it answers needs no supplied value", async () => {
        const carried = { API_TOKEN: "a", DATABASE_URL: "b" };
        const { service, sdlSecretsService } = setup({ inherited: carried });

        await service.create({ userId: "user-1", sdl: SDL_OF_A_REDEPLOY, inheritSecretsFrom: SOURCE_DSEQ });

        expect(sdlSecretsService.receive).toHaveBeenCalledWith(expect.objectContaining({ inherited: carried }));
      });

      it("holds everything it did not derive from this request's own document to the seal limits", async () => {
        const replaced = faker.internet.url();
        const { service, sdlSecretsService } = setup({ inherited: { API_TOKEN: "a", DATABASE_URL: "stale" }, received: { DATABASE_URL: replaced } });

        await service.create({ userId: "user-1", sdl: SDL_OF_A_REDEPLOY, sealedSecrets: CLIENT_SEAL, inheritSecretsFrom: SOURCE_DSEQ });

        expect(sdlSecretsService.assertStorable).toHaveBeenCalledWith({ API_TOKEN: "a", DATABASE_URL: replaced }, "carried");
      });

      it("leaves what it derived out of that bound, the sdl's own size ceiling already holding it", async () => {
        const { service, sdlSecretsService } = setup({ inherited: { API_TOKEN: "a" } });

        await service.create({ userId: "user-1", sdl: SDL_OF_A_REDEPLOY_WITH_PLAINTEXT, inheritSecretsFrom: SOURCE_DSEQ });

        expect(sdlSecretsService.assertStorable).toHaveBeenCalledWith({ API_TOKEN: "a" }, "carried");
      });

      it("leaves an inherited value a derived name displaces out of that bound, it never being stored", async () => {
        const { service, sdlSecretsService } = setup({ inherited: { API_TOKEN: "a", s0_e1: "stale" } });

        await service.create({ userId: "user-1", sdl: SDL_OF_A_REDEPLOY_WITH_PLAINTEXT, inheritSecretsFrom: SOURCE_DSEQ });

        expect(sdlSecretsService.assertStorable).toHaveBeenCalledWith({ API_TOKEN: "a" }, "carried");
      });

      it("refuses a chain that would carry more than a deployment may hold, before minting a dseq", async () => {
        const { service, deploymentSettingRepository, signerService } = setup({
          inherited: { API_TOKEN: "a", DATABASE_URL: "b" },
          maxCount: 1
        });
        const now = vi.spyOn(Date, "now");

        await expect(service.create({ userId: "user-1", sdl: SDL_OF_A_REDEPLOY, inheritSecretsFrom: SOURCE_DSEQ })).rejects.toMatchObject({
          status: 400,
          message: "At most 1 secrets may be carried by one deployment, counting those inherited from another"
        });

        expect(now).not.toHaveBeenCalled();
        expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
        expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      });

      describe("a source it cannot read", () => {
        it("answers the not found the lookup raised", async () => {
          const { service } = setup({ inheritanceError: createError(404, "No deployment was found to inherit secrets from") });

          await expect(service.create({ userId: "user-1", sdl: SDL_OF_A_REDEPLOY, inheritSecretsFrom: SOURCE_DSEQ })).rejects.toMatchObject({ status: 404 });
        });

        it("answers the conflict the lookup raised for a token beyond this data key", async () => {
          const { service } = setup({
            inheritanceError: createError(409, "The secrets recorded for the deployment being inherited from can no longer be decrypted")
          });

          await expect(service.create({ userId: "user-1", sdl: SDL_OF_A_REDEPLOY, inheritSecretsFrom: SOURCE_DSEQ })).rejects.toMatchObject({ status: 409 });
        });

        it("mints no dseq, seals nothing, records nothing and broadcasts nothing", async () => {
          const { service, sdlSecretsService, deploymentSettingRepository, signerService, txService } = setup({
            inheritanceError: createError(409, "unreadable")
          });
          const now = vi.spyOn(Date, "now");

          await expect(service.create({ userId: "user-1", sdl: SDL_OF_A_REDEPLOY, inheritSecretsFrom: SOURCE_DSEQ })).rejects.toThrow();

          expect(now).not.toHaveBeenCalled();
          expect(sdlSecretsService.sealForStorage).not.toHaveBeenCalled();
          expect(txService.transaction).not.toHaveBeenCalled();
          expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
          expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
        });
      });
    });
  });

  describe("acceptCreate", () => {
    it("records the definition and its compensation without sending anything to the chain", async () => {
      const { service, deploymentSettingRepository, jobQueueService, signerService } = setup();

      await service.acceptCreate({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(deploymentSettingRepository.upsertDefinition).toHaveBeenCalledTimes(1);
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(expect.any(DeleteUnbackedDeploymentSetting), expect.anything());
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(jobQueueService.cancelCreatedBy).not.toHaveBeenCalled();
    });

    it("hands over who creates which deployment and the very message it checked, in a form a job payload keeps intact", async () => {
      const { service, signerService } = setup();
      vi.spyOn(Date, "now").mockReturnValue(Number(ACCEPTED_DSEQ));

      const { accepted } = await service.acceptCreate({ userId: "user-1", sdl: SDL_WITH_SECRETS, sealedSecrets: SEAL });
      const [, [checked]] = signerService.assertCanBroadcast.mock.calls[0];

      expect(accepted).toEqual({ userId: "user-1", walletId: wallet.id, dseq: ACCEPTED_DSEQ, message: expect.any(String) });
      expect(decodeCreateDeploymentMessage(JSON.parse(JSON.stringify(accepted)).message)).toEqual(checked);
    });

    it("marks the member who asked as onboarded once the create is accepted", async () => {
      const { service, userRepository } = setup();

      await service.acceptCreate({ userId: "member-1", sdl: SDL_WITH_SECRETS });

      expect(userRepository.markOnboarded).toHaveBeenCalledWith("member-1");
    });

    it("leaves a refused create's member where onboarding found them", async () => {
      const { service, signerService, userRepository } = setup();
      signerService.assertCanBroadcast.mockRejectedValue(createError(402, "Insufficient balance"));

      await expect(service.acceptCreate({ userId: "user-1", sdl: SDL_WITH_SECRETS })).rejects.toMatchObject({ status: 402 });

      expect(userRepository.markOnboarded).not.toHaveBeenCalled();
    });

    it("still accepts the create when marking the member onboarded fails, and logs the failure", async () => {
      const { service, userRepository, logger } = setup();
      const failure = new Error("database unavailable");
      userRepository.markOnboarded.mockRejectedValue(failure);
      vi.spyOn(Date, "now").mockReturnValue(Number(ACCEPTED_DSEQ));

      const { accepted } = await service.acceptCreate({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(accepted.dseq).toBe(ACCEPTED_DSEQ);
      expect(logger.error).toHaveBeenCalledWith({ event: "MARK_ONBOARDED_FAILED", userId: "user-1", error: failure });
    });

    it("hands over the team wallet the request resolved for the member who asked, leaving the project to the record it filed", async () => {
      const teamWallet = createOrganizationWallet({ id: 7, address: wallet.address });
      const { service } = setup({ wallet: teamWallet, filingProjectId: PROJECT_ID });
      vi.spyOn(Date, "now").mockReturnValue(Number(ACCEPTED_DSEQ));

      const { accepted } = await service.acceptCreate({ userId: "member-1", sdl: SDL_WITH_SECRETS });

      expect(accepted).toEqual({ userId: "member-1", walletId: 7, dseq: ACCEPTED_DSEQ, message: expect.any(String) });
    });
  });

  describe("assertCanFundCreate", () => {
    it("checks a create of the document with the default deposit against the signer and the filing project's budget", async () => {
      const { service, sdlService, rpcMessageService, signerService, depositLedger, deploymentProjectService } = setup({ filingProjectId: PROJECT_ID });
      vi.spyOn(Date, "now").mockReturnValue(Number(ACCEPTED_DSEQ));

      await service.assertCanFundCreate({ userId: "user-1", sdl: SDL_WITH_SECRETS, projectId: PROJECT_ID });

      const createMsg = rpcMessageService.getCreateDeploymentMsg.mock.results[0].value;
      expect(deploymentProjectService.resolveFilingProject).toHaveBeenCalledWith(PROJECT_ID);
      expect(sdlService.generateResolvedManifest).toHaveBeenCalledWith({ sdl: SDL_WITH_SECRETS, secrets: {}, isTrialing: false });
      expect(rpcMessageService.getCreateDeploymentMsg).toHaveBeenCalledWith({
        owner: wallet.address,
        dseq: ACCEPTED_DSEQ,
        groups: resolvedManifestValue.groupSpecs,
        denom: "uakt",
        amount: 500000,
        hash: new Uint8Array([4, 5, 6]),
        reclamation: undefined
      });
      expect(signerService.assertCanBroadcast).toHaveBeenCalledWith("user-1", [createMsg]);
      expect(depositLedger.assertWithinBudgets).toHaveBeenCalledWith(wallet.id, [createMsg], { filingProjectId: PROJECT_ID });
    });

    it("records, seals, queues and signs nothing", async () => {
      const { service, deploymentSettingRepository, sdlSecretsService, jobQueueService, signerService, userRepository } = setup();

      await service.assertCanFundCreate({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
      expect(sdlSecretsService.sealForStorage).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(userRepository.markOnboarded).not.toHaveBeenCalled();
    });

    it("checks a trial without orphans, resolving the document as a trial's and closing nothing", async () => {
      const { service, sdlService, staleDeploymentsCleaner, signerService } = setup({ isTrialing: true });
      staleDeploymentsCleaner.hasAbandonedForWallet.mockResolvedValue(false);

      await service.assertCanFundCreate({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(sdlService.generateResolvedManifest).toHaveBeenCalledWith(expect.objectContaining({ isTrialing: true }));
      expect(staleDeploymentsCleaner.hasAbandonedForWallet).toHaveBeenCalledWith(expect.objectContaining({ id: wallet.id, address: wallet.address }), 0);
      expect(staleDeploymentsCleaner.cleanUpForWallet).not.toHaveBeenCalled();
      expect(signerService.assertCanBroadcast).toHaveBeenCalledTimes(1);
    });

    it("leaves a trial holding orphans to the create, which reclaims them before its own check", async () => {
      const { service, staleDeploymentsCleaner, signerService, depositLedger } = setup({ isTrialing: true });
      staleDeploymentsCleaner.hasAbandonedForWallet.mockResolvedValue(true);

      await service.assertCanFundCreate({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(staleDeploymentsCleaner.cleanUpForWallet).not.toHaveBeenCalled();
      expect(signerService.assertCanBroadcast).not.toHaveBeenCalled();
      expect(depositLedger.assertWithinBudgets).not.toHaveBeenCalled();
    });

    it("leaves a trial to the create when its orphans cannot be looked up", async () => {
      const { service, staleDeploymentsCleaner, signerService, logger } = setup({ isTrialing: true });
      const lookupFailure = new Error("chain db unavailable");
      staleDeploymentsCleaner.hasAbandonedForWallet.mockRejectedValue(lookupFailure);

      await service.assertCanFundCreate({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(signerService.assertCanBroadcast).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith({ event: "TRIAL_ORPHAN_LOOKUP_FAILED", address: wallet.address, error: lookupFailure });
    });

    it("does not look for orphans of a paying wallet", async () => {
      const { service, staleDeploymentsCleaner } = setup();

      await service.assertCanFundCreate({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(staleDeploymentsCleaner.hasAbandonedForWallet).not.toHaveBeenCalled();
    });

    it("passes on the signer's refusal without checking the budget", async () => {
      const { service, signerService, depositLedger } = setup();
      const refusal = createError(402, "Not enough balance to cover the deployment deposit.", { errorCode: "insufficient_balance" });
      signerService.assertCanBroadcast.mockRejectedValue(refusal);

      await expect(service.assertCanFundCreate({ userId: "user-1", sdl: SDL_WITH_SECRETS })).rejects.toBe(refusal);

      expect(depositLedger.assertWithinBudgets).not.toHaveBeenCalled();
    });
  });

  describe("createOnChain", () => {
    it("broadcasts the accepted message and retires the compensation", async () => {
      const { service, signerService, jobQueueService, accepted } = setup();
      const txResult = { code: 0, transactionHash: "tx-hash", hash: "tx-hash", rawLog: "" };
      signerService.executeDecodedTxByUserWallet.mockResolvedValue(txResult);

      await expect(service.createOnChain(accepted)).resolves.toBe(txResult);

      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledWith(wallet, [decodeCreateDeploymentMessage(accepted.message)], {
        actingUserId: "user-1"
      });
      expect(jobQueueService.cancelCreatedBy).toHaveBeenCalledWith({
        name: DeleteUnbackedDeploymentSetting[JOB_NAME],
        singletonKey: `deleteUnbackedDeploymentSetting.user-1.${ACCEPTED_DSEQ}`
      });
    });

    it("signs with the team wallet the request resolved, for the member who asked and into the project it was filed in", async () => {
      const teamWallet = createOrganizationWallet({ id: 7, address: wallet.address });
      const { service, signerService, walletReaderService, deploymentOrganizationActivityService, accepted } = setup({
        wallet: teamWallet,
        filingProjectId: PROJECT_ID
      });

      await service.createOnChain(accepted);

      expect(walletReaderService.getWalletById).toHaveBeenCalledWith(7);
      expect(walletReaderService.getWalletByUserId).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledWith(teamWallet, [decodeCreateDeploymentMessage(accepted.message)], {
        actingUserId: "user-1",
        filingProjectId: PROJECT_ID
      });
      expect(deploymentOrganizationActivityService.recordCreated).toHaveBeenCalledWith({ wallet: teamWallet, dseq: ACCEPTED_DSEQ }, "user-1");
    });

    it("files the created deployment in the organization feed once its compensation is retired", async () => {
      const { service, jobQueueService, deploymentOrganizationActivityService, accepted } = setup();

      await service.createOnChain(accepted);

      expect(deploymentOrganizationActivityService.recordCreated).toHaveBeenCalledWith({ wallet, dseq: ACCEPTED_DSEQ }, "user-1");
      expect(jobQueueService.cancelCreatedBy.mock.invocationCallOrder[0]).toBeLessThan(
        deploymentOrganizationActivityService.recordCreated.mock.invocationCallOrder[0]
      );
    });

    it("records the deploy once the create lands on chain", async () => {
      const { service, templateUsageService, templateUsageEventRepository, deploymentOrganizationActivityService, definition, accepted } = setup({
        definitionTemplateId: "hello-world"
      });

      await service.createOnChain(accepted);

      expect(templateUsageService.recordDeployed).toHaveBeenCalledTimes(1);
      expect(templateUsageService.recordDeployed).toHaveBeenCalledWith(definition, wallet);
      expect(deploymentOrganizationActivityService.recordCreated.mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(templateUsageService.recordDeployed).mock.invocationCallOrder[0]
      );
      expect(templateUsageEventRepository.record).toHaveBeenCalledWith(
        expect.objectContaining({ source: "awesome_akash", templateRef: "hello-world", action: "deploy", deploymentSettingId: DEPLOYMENT_SETTING_ID })
      );
    });

    it("records no deploy for a create that never lands", async () => {
      const { service, signerService, templateUsageService, accepted } = setup({ definitionTemplateId: "hello-world" });
      const failure = new Error("broadcast failed");
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(failure);

      await expect(service.createOnChain(accepted)).rejects.toBe(failure);

      expect(templateUsageService.recordDeployed).not.toHaveBeenCalled();
    });

    it("returns the signed create even when recording its usage fails", async () => {
      const { service, signerService, templateUsageEventRepository, logger, accepted } = setup({ definitionTemplateId: "hello-world" });
      const txResult = { code: 0, transactionHash: "tx-hash", hash: "tx-hash", rawLog: "" };
      signerService.executeDecodedTxByUserWallet.mockResolvedValue(txResult);
      const failure = new Error("connection reset");
      templateUsageEventRepository.record.mockRejectedValue(failure);

      await expect(service.createOnChain(accepted)).resolves.toBe(txResult);

      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "TEMPLATE_USAGE_RECORD_FAILED", action: "deploy", error: failure }));
    });

    it("refuses without signing when the wallet the request resolved can no longer sign", async () => {
      const { service, signerService, walletReaderService, accepted } = setup();
      walletReaderService.getWalletById.mockRejectedValue(createError(404, "UserWallet Not Found"));

      await expect(service.createOnChain(accepted)).rejects.toMatchObject({ status: 404 });

      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("stamps the record before sending, so the compensation proves an absence only from this send on", async () => {
      const { service, signerService, deploymentSettingRepository, accepted } = setup();

      await service.createOnChain(accepted);

      expect(deploymentSettingRepository.recordCreateAttempt).toHaveBeenCalledWith(DEPLOYMENT_SETTING_ID);
      expect(deploymentSettingRepository.recordCreateAttempt.mock.invocationCallOrder[0]).toBeLessThan(
        signerService.executeDecodedTxByUserWallet.mock.invocationCallOrder[0]
      );
    });

    it("stamps nothing when it sends nothing", async () => {
      const { service, deploymentSettingRepository, accepted } = setup({ compensationWaiting: false });

      await expect(service.createOnChain(accepted)).rejects.toMatchObject({ status: 409 });

      expect(deploymentSettingRepository.recordCreateAttempt).not.toHaveBeenCalled();
    });

    it("checks the member may still sign right before it stamps and sends", async () => {
      const { service, signerService, deploymentSettingRepository, accepted } = setup();
      const assertMayStillSign = vi.fn().mockResolvedValue(undefined);

      await service.createOnChain(accepted, { assertMayStillSign });

      expect(assertMayStillSign).toHaveBeenCalledTimes(1);
      expect(assertMayStillSign.mock.invocationCallOrder[0]).toBeLessThan(deploymentSettingRepository.recordCreateAttempt.mock.invocationCallOrder[0]);
      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledTimes(1);
    });

    it("signs and stamps nothing once the member may no longer sign", async () => {
      const { service, signerService, deploymentSettingRepository, jobQueueService, accepted } = setup();
      const revoked = createError(403, "You no longer have access to this deployment.", { errorCode: "access_revoked" });

      await expect(service.createOnChain(accepted, { assertMayStillSign: vi.fn().mockRejectedValue(revoked) })).rejects.toBe(revoked);

      expect(deploymentSettingRepository.recordCreateAttempt).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(jobQueueService.cancelCreatedBy).not.toHaveBeenCalled();
    });

    it("sends a first attempt to the chain without reading it first", async () => {
      const { service, signerService, deploymentHttpService, accepted } = setup({ onChainVersion: RECORDED_VERSION });

      await service.createOnChain(accepted);

      expect(deploymentHttpService.findByOwnerAndDseq).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledTimes(1);
      expect(signerService.followUpLandedTx).not.toHaveBeenCalled();
    });

    it("refuses without sending anything once the compensation has deleted the definition", async () => {
      const { service, signerService, deploymentSettingRepository, logger, accepted } = setup({ definitionDeleted: true });

      await expect(service.createOnChain(accepted)).rejects.toMatchObject({
        status: 409,
        errorCode: "deployment_create_expired",
        message: "This deployment request expired before it reached the chain. Create the deployment again."
      });

      expect(deploymentSettingRepository.findOneOfWallet).toHaveBeenCalledWith(wallet, ACCEPTED_DSEQ);
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith({ event: "DEPLOYMENT_CREATE_EXPIRED", userId: "user-1", dseq: ACCEPTED_DSEQ });
    });

    it("refuses a message naming no deployment, signing nothing", async () => {
      const { service, signerService, accepted } = setup();
      const unnamed = { ...accepted, message: encodeCreateDeploymentMessage(MsgCreateDeployment.fromPartial({})) };

      await expect(service.createOnChain(unnamed)).rejects.toMatchObject({ status: 403, errorCode: "message_signer_mismatch" });

      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("refuses without sending anything when the wallet's record under the dseq was filed by another member", async () => {
      const { service, signerService, deploymentHttpService, accepted } = setup({ definitionFiledBy: "member-2", onChainVersion: RECORDED_VERSION });

      await expect(service.createOnChain(accepted, { retry: true })).rejects.toMatchObject({ status: 409, errorCode: "deployment_create_expired" });

      expect(deploymentHttpService.findByOwnerAndDseq).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(signerService.followUpLandedTx).not.toHaveBeenCalled();
    });

    it.each([
      { case: "under another owner than the signing wallet", retry: false, mismatch: { acceptedOwner: "akash1someoneelse" } },
      { case: "under another owner than the signing wallet", retry: true, mismatch: { acceptedOwner: "akash1someoneelse" } },
      { case: "another deployment than the accepted one", retry: false, mismatch: { acceptedMessageDseq: "1748400000001" } },
      { case: "another deployment than the accepted one", retry: true, mismatch: { acceptedMessageDseq: "1748400000001" } }
    ])("refuses a message creating $case, reading, signing and adopting nothing (retry $retry)", async ({ retry, mismatch }) => {
      const { service, signerService, deploymentHttpService, deploymentSettingRepository, logger, accepted } = setup({
        ...mismatch,
        onChainVersion: RECORDED_VERSION
      });

      await expect(service.createOnChain(accepted, { retry })).rejects.toMatchObject({
        status: 403,
        errorCode: "message_signer_mismatch",
        message: "The create message does not match the deployment accepted for this wallet"
      });

      expect(deploymentSettingRepository.findOneOfWallet).not.toHaveBeenCalled();
      expect(deploymentHttpService.findByOwnerAndDseq).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(signerService.followUpLandedTx).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith({ event: "DEPLOYMENT_CREATE_MESSAGE_MISMATCH", walletId: wallet.id, dseq: ACCEPTED_DSEQ });
    });

    it("refuses without sending anything once its compensation is no longer safely waiting", async () => {
      const { service, signerService, jobQueueService, accepted } = setup({ compensationWaiting: false });

      await expect(service.createOnChain(accepted)).rejects.toMatchObject({ status: 409, errorCode: "deployment_create_expired" });

      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(jobQueueService.cancelCreatedBy).not.toHaveBeenCalled();
    });

    it("asks for the request's own compensation, not due before the signer could have given up", async () => {
      const { service, jobQueueService, accepted } = setup();
      vi.spyOn(Date, "now").mockReturnValue(Number(ACCEPTED_DSEQ));

      await service.createOnChain(accepted);

      expect(jobQueueService.hasWaitingSingleton).toHaveBeenCalledWith({
        name: DeleteUnbackedDeploymentSetting[JOB_NAME],
        singletonKey: `deleteUnbackedDeploymentSetting.user-1.${ACCEPTED_DSEQ}`,
        notDueBefore: new Date(Number(ACCEPTED_DSEQ) + SIGNER_REQUEST_TIMEOUT_MS)
      });
    });

    it("reads nothing from the chain for a failure that does not say the deployment exists", async () => {
      const { service, signerService, deploymentHttpService, accepted } = setup({ onChainVersion: RECORDED_VERSION });
      const failure = new Error("broadcast failed");
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(failure);

      await expect(service.createOnChain(accepted)).rejects.toBe(failure);

      expect(deploymentHttpService.findByOwnerAndDseq).not.toHaveBeenCalled();
    });

    it.each([
      { outcome: "unknown", error: new TxOutcomeUnknownError("ABC123") },
      { outcome: "not included", error: new TxNotIncludedError("ABC123") }
    ])("answers an undecided $outcome outcome as it is, leaving the compensation for a retry to settle", async ({ error }) => {
      const { service, signerService, jobQueueService, deploymentHttpService, accepted } = setup({ onChainVersion: RECORDED_VERSION });
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(error);

      await expect(service.createOnChain(accepted)).rejects.toBe(error);

      expect(deploymentHttpService.findByOwnerAndDseq).not.toHaveBeenCalled();
      expect(jobQueueService.cancelCreatedBy).not.toHaveBeenCalled();
    });

    describe("when the chain refuses it as a deployment that already exists", () => {
      it("adopts the deployment at the version the request recorded, following it up and retiring the compensation once each", async () => {
        const { service, signerService, jobQueueService, accepted } = setup({ onChainVersion: RECORDED_VERSION });
        signerService.executeDecodedTxByUserWallet.mockRejectedValue(deploymentExistsError());

        await expect(service.createOnChain(accepted)).resolves.toEqual(ADOPTED_TX);

        expect(signerService.followUpLandedTx).toHaveBeenCalledTimes(1);
        expect(signerService.followUpLandedTx).toHaveBeenCalledWith(wallet, [decodeCreateDeploymentMessage(accepted.message)], { actingUserId: "user-1" });
        expect(jobQueueService.cancelCreatedBy).toHaveBeenCalledTimes(1);
      });

      it("follows a team wallet's deployment up for the member who asked, into the project it was filed in, and files it in the organization feed", async () => {
        const teamWallet = createOrganizationWallet({ id: 7, address: wallet.address });
        const { service, signerService, deploymentOrganizationActivityService, accepted } = setup({
          wallet: teamWallet,
          filingProjectId: PROJECT_ID,
          onChainVersion: RECORDED_VERSION
        });
        signerService.executeDecodedTxByUserWallet.mockRejectedValue(deploymentExistsError());

        await expect(service.createOnChain(accepted)).resolves.toEqual(ADOPTED_TX);

        expect(signerService.followUpLandedTx).toHaveBeenCalledWith(teamWallet, [decodeCreateDeploymentMessage(accepted.message)], {
          actingUserId: "user-1",
          filingProjectId: PROJECT_ID
        });
        expect(deploymentOrganizationActivityService.recordCreated).toHaveBeenCalledWith({ wallet: teamWallet, dseq: ACCEPTED_DSEQ }, "user-1");
      });

      it("reads the deployment the message creates", async () => {
        const { service, signerService, deploymentHttpService, accepted } = setup({ onChainVersion: RECORDED_VERSION });
        signerService.executeDecodedTxByUserWallet.mockRejectedValue(deploymentExistsError());

        await service.createOnChain(accepted);

        expect(deploymentHttpService.findByOwnerAndDseq).toHaveBeenCalledWith(wallet.address, ACCEPTED_DSEQ);
      });

      it("answers the refusal when the deployment under that dseq is at another version", async () => {
        const { service, signerService, jobQueueService, accepted } = setup({ onChainVersion: Buffer.from("another version").toString("base64") });
        const refusal = deploymentExistsError();
        signerService.executeDecodedTxByUserWallet.mockRejectedValue(refusal);

        await expect(service.createOnChain(accepted)).rejects.toBe(refusal);

        expect(signerService.followUpLandedTx).not.toHaveBeenCalled();
        expect(jobQueueService.cancelCreatedBy).not.toHaveBeenCalled();
      });

      it("answers the refusal when the chain reports no such deployment", async () => {
        const { service, signerService, accepted } = setup();
        const refusal = deploymentExistsError();
        signerService.executeDecodedTxByUserWallet.mockRejectedValue(refusal);

        await expect(service.createOnChain(accepted)).rejects.toBe(refusal);

        expect(signerService.followUpLandedTx).not.toHaveBeenCalled();
      });

      it("answers the refusal rather than the failed read when the deployment cannot be read", async () => {
        const { service, signerService, deploymentHttpService, accepted } = setup();
        const refusal = deploymentExistsError();
        signerService.executeDecodedTxByUserWallet.mockRejectedValue(refusal);
        deploymentHttpService.findByOwnerAndDseq.mockRejectedValue(new Error("socket hang up"));

        await expect(service.createOnChain(accepted)).rejects.toBe(refusal);
      });
    });

    describe("on a retry", () => {
      it("adopts the deployment an undecided attempt created, without sending it again", async () => {
        const { service, signerService, jobQueueService, logger, accepted } = setup({ onChainVersion: RECORDED_VERSION });
        signerService.executeDecodedTxByUserWallet.mockRejectedValueOnce(new TxOutcomeUnknownError("ABC123"));
        await expect(service.createOnChain(accepted)).rejects.toBeInstanceOf(TxOutcomeUnknownError);

        await expect(service.createOnChain(accepted, { retry: true })).resolves.toEqual(ADOPTED_TX);

        expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledTimes(1);
        expect(signerService.followUpLandedTx).toHaveBeenCalledTimes(1);
        expect(jobQueueService.cancelCreatedBy).toHaveBeenCalledTimes(1);
        expect(logger.info).toHaveBeenCalledWith({ event: "DEPLOYMENT_CREATE_ADOPTED", userId: "user-1", walletId: wallet.id, dseq: ACCEPTED_DSEQ });
      });

      it("records the deploy when a retry adopts an earlier create", async () => {
        const { service, templateUsageService, templateUsageEventRepository, definition, accepted } = setup({
          onChainVersion: RECORDED_VERSION,
          definitionTemplateId: "hello-world"
        });

        await expect(service.createOnChain(accepted, { retry: true })).resolves.toEqual(ADOPTED_TX);

        expect(templateUsageService.recordDeployed).toHaveBeenCalledTimes(1);
        expect(templateUsageService.recordDeployed).toHaveBeenCalledWith(definition, wallet);
        expect(templateUsageEventRepository.record).toHaveBeenCalledWith(
          expect.objectContaining({ action: "deploy", deploymentSettingId: DEPLOYMENT_SETTING_ID })
        );
      });

      it("adopts a deployment an earlier attempt created without asking whether the member may still sign, since it signs nothing", async () => {
        const { service, signerService, accepted } = setup({ onChainVersion: RECORDED_VERSION });
        const assertMayStillSign = vi
          .fn()
          .mockRejectedValue(createError(403, "You no longer have access to this deployment.", { errorCode: "access_revoked" }));

        await expect(service.createOnChain(accepted, { retry: true, assertMayStillSign })).resolves.toEqual(ADOPTED_TX);

        expect(assertMayStillSign).not.toHaveBeenCalled();
        expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      });

      it("adopts even once the compensation stopped waiting, since it sends nothing", async () => {
        const { service, signerService, accepted } = setup({ onChainVersion: RECORDED_VERSION, compensationWaiting: false });

        await expect(service.createOnChain(accepted, { retry: true })).resolves.toEqual(ADOPTED_TX);

        expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      });

      it("sends the create again when the chain holds no deployment under its dseq", async () => {
        const { service, signerService, jobQueueService, accepted } = setup();
        const txResult = { code: 0, transactionHash: "tx-hash", hash: "tx-hash", rawLog: "" };
        signerService.executeDecodedTxByUserWallet.mockResolvedValue(txResult);

        await expect(service.createOnChain(accepted, { retry: true })).resolves.toBe(txResult);

        expect(signerService.followUpLandedTx).not.toHaveBeenCalled();
        expect(jobQueueService.cancelCreatedBy).toHaveBeenCalledTimes(1);
      });

      it("sends nothing when the chain cannot be read", async () => {
        const { service, signerService, deploymentHttpService, accepted } = setup();
        const unreadable = new Error("socket hang up");
        deploymentHttpService.findByOwnerAndDseq.mockRejectedValue(unreadable);

        await expect(service.createOnChain(accepted, { retry: true })).rejects.toBe(unreadable);

        expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      });

      it("still refuses once the compensation has deleted the definition, reading nothing", async () => {
        const { service, deploymentHttpService, accepted } = setup({ definitionDeleted: true, onChainVersion: RECORDED_VERSION });

        await expect(service.createOnChain(accepted, { retry: true })).rejects.toMatchObject({ status: 409, errorCode: "deployment_create_expired" });

        expect(deploymentHttpService.findByOwnerAndDseq).not.toHaveBeenCalled();
      });

      it("never adopts a deployment the definition recorded no version for", async () => {
        const { service, signerService, accepted } = setup({ recordedVersion: null, onChainVersion: RECORDED_VERSION });

        await service.createOnChain(accepted, { retry: true });

        expect(signerService.followUpLandedTx).not.toHaveBeenCalled();
        expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledTimes(1);
      });

      it("keeps the compensation for the next retry when the follow-up work of an adopted deployment fails", async () => {
        const { service, signerService, jobQueueService, accepted } = setup({ onChainVersion: RECORDED_VERSION });
        const failure = new Error("queue down");
        signerService.followUpLandedTx.mockRejectedValue(failure);

        await expect(service.createOnChain(accepted, { retry: true })).rejects.toBe(failure);

        expect(jobQueueService.cancelCreatedBy).not.toHaveBeenCalled();
      });
    });
  });

  describe("createInBackground", () => {
    it.each([true, undefined])("leaves the gpu bid checks to the queued create, which knows when the deployment lands: %s", async recordGpuBids => {
      const { service, jobQueueService, userGpuBidCheckService } = setup();

      await service.createInBackground({ userId: "user-1", sdl: SDL_WITH_SECRETS, recordGpuBids });

      const createJob = jobQueueService.enqueue.mock.calls.map(([job]) => job).find(job => job instanceof CreateDeployment);
      expect(createJob).toEqual(expect.objectContaining({ data: expect.objectContaining({ recordGpuBids }) }));
      expect(userGpuBidCheckService.scheduleFor).not.toHaveBeenCalled();
    });

    it("hands a one-click deploy's auto lease to the queued create and says so in its answer", async () => {
      const { service, jobQueueService } = setup();

      const queued = await service.createInBackground({ userId: "user-1", sdl: SDL_WITH_SECRETS, autoLease: true });

      const createJob = jobQueueService.enqueue.mock.calls.map(([job]) => job).find(job => job instanceof CreateDeployment);
      expect(createJob).toEqual(expect.objectContaining({ data: expect.objectContaining({ autoLease: true }) }));
      expect(queued).toEqual(expect.objectContaining({ autoLease: true }));
    });

    it("answers without an auto lease for a create that did not ask Console to pick its provider", async () => {
      const { service, jobQueueService } = setup();

      const queued = await service.createInBackground({ userId: "user-1", sdl: SDL_WITH_SECRETS, autoLease: false });

      const createJob = jobQueueService.enqueue.mock.calls.map(([job]) => job).find(job => job instanceof CreateDeployment);
      expect(createJob?.data).not.toHaveProperty("autoLease");
      expect(queued).not.toHaveProperty("autoLease");
    });

    it("answers with the new deployment, the manifest a create made during the request answers with and the activity to follow, sending nothing to the chain", async () => {
      const { service, signerService, activityService } = setup();
      vi.spyOn(Date, "now").mockReturnValue(Number(ACCEPTED_DSEQ));

      const queued = await service.createInBackground({ userId: "user-1", sdl: SDL_WITH_SECRETS });

      expect(queued).toEqual({ dseq: ACCEPTED_DSEQ, manifest: expect.stringContaining("test-group"), activityId: expect.any(String) });
      expect(queued.manifest).not.toContain("resolved-group");
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(activityService.record).not.toHaveBeenCalled();
    });

    it("queues the accepted create under one key per wallet and deployment with its retries, its pending activity and a later check in one transaction", async () => {
      const { service, txService, jobQueueService, activityService } = setup();
      vi.useFakeTimers({ now: new Date(Number(ACCEPTED_DSEQ)), toFake: ["Date"] });
      let isInTransaction = false;
      const writtenInTransaction: boolean[] = [];
      txService.transaction.mockImplementation(async cb => {
        isInTransaction = true;
        try {
          return await cb();
        } finally {
          isInTransaction = false;
        }
      });
      jobQueueService.enqueue.mockImplementation(async job => {
        writtenInTransaction.push(isInTransaction);
        return job instanceof CreateDeployment ? "create-job-1" : COMPENSATION_JOB_ID;
      });
      activityService.open.mockImplementation(async () => {
        writtenInTransaction.push(isInTransaction);
      });

      const { accepted, created } = await createSpyingOnAccepted(service, () => service.createInBackground({ userId: "user-1", sdl: SDL_WITH_SECRETS }));
      const { activityId } = await created;

      expect(accepted.walletId).toBe(wallet.id);
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new CreateDeployment({ ...accepted, activityId }), {
        singletonKey: createDeploymentKeyFor({ walletId: wallet.id, dseq: ACCEPTED_DSEQ }),
        ...CREATE_DEPLOYMENT_RETRY_OPTIONS
      });
      expect(activityService.open).toHaveBeenCalledWith({
        id: activityId,
        userId: "user-1",
        organizationId: wallet.organizationId,
        type: "deployment_create",
        status: "pending",
        initiator: "user",
        meta: { dseq: ACCEPTED_DSEQ },
        dedupeKey: null
      });
      expect(jobQueueService.enqueue).toHaveBeenLastCalledWith(
        new ReconcileDeploymentCreate({ ...accepted, activityId, createJobId: "create-job-1" }),
        reconcileDeploymentCreateOptionsFor(activityId, new Date(Number(ACCEPTED_DSEQ)))
      );
      expect(writtenInTransaction).toEqual([true, true, true, true]);
      expect(txService.transaction).toHaveBeenCalledTimes(2);
    });

    it("queues a team wallet's create for that wallet, reporting it in the feed of the member who asked", async () => {
      const teamWallet = createOrganizationWallet({ id: 7, address: wallet.address });
      const { service, jobQueueService, activityService } = setup({ wallet: teamWallet });
      vi.spyOn(Date, "now").mockReturnValue(Number(ACCEPTED_DSEQ));

      const { activityId } = await service.createInBackground({ userId: "member-1", sdl: SDL_WITH_SECRETS });

      const createJob = jobQueueService.enqueue.mock.calls.map(([job]) => job).find(job => job instanceof CreateDeployment);
      expect(createJob?.data).toEqual({ userId: "member-1", walletId: 7, dseq: ACCEPTED_DSEQ, message: expect.any(String), activityId });
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(createJob, expect.objectContaining({ singletonKey: `createDeployment.7.${ACCEPTED_DSEQ}` }));
      expect(activityService.open).toHaveBeenCalledWith(expect.objectContaining({ id: activityId, userId: "member-1", type: "deployment_create" }));
    });

    it("refuses as a create made during the request would, queueing and recording nothing", async () => {
      const { service, signerService, jobQueueService, activityService } = setup();
      const refusal = createError(402, "Not enough balance to cover the deployment deposit.");
      signerService.assertCanBroadcast.mockRejectedValue(refusal);

      await expect(service.createInBackground({ userId: "user-1", sdl: SDL_WITH_SECRETS })).rejects.toBe(refusal);

      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(activityService.open).not.toHaveBeenCalled();
    });

    it("answers 409 and opens no activity when a create of the same deployment is already queued", async () => {
      const { service, jobQueueService, activityService } = setup();
      jobQueueService.enqueue.mockImplementation(async job => (job instanceof CreateDeployment ? null : COMPENSATION_JOB_ID));

      await expect(service.createInBackground({ userId: "user-1", sdl: SDL_WITH_SECRETS })).rejects.toMatchObject({
        status: 409,
        message: "This deployment is already being created"
      });

      expect(activityService.open).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalledWith(expect.any(ReconcileDeploymentCreate), expect.anything());
    });
  });

  describe("reconcileCreate", () => {
    it("adopts a deployment found at the version the create recorded and answers it created", async () => {
      const { service, signerService, jobQueueService, deploymentPresenceService, accepted } = setup({ onChainVersion: RECORDED_VERSION });

      await expect(service.reconcileCreate(accepted)).resolves.toBe(true);

      expect(signerService.followUpLandedTx).toHaveBeenCalledWith(wallet, [decodeCreateDeploymentMessage(accepted.message)], { actingUserId: "user-1" });
      expect(jobQueueService.cancelCreatedBy).toHaveBeenCalledTimes(1);
      expect(deploymentPresenceService.isOnChain).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("records the deploy when the reconcile adopts the create", async () => {
      const { service, templateUsageService, templateUsageEventRepository, definition, accepted } = setup({
        onChainVersion: RECORDED_VERSION,
        definitionTemplateId: "hello-world"
      });

      await expect(service.reconcileCreate(accepted)).resolves.toBe(true);

      expect(templateUsageService.recordDeployed).toHaveBeenCalledTimes(1);
      expect(templateUsageService.recordDeployed).toHaveBeenCalledWith(definition, wallet);
      expect(templateUsageEventRepository.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: "deploy", deploymentSettingId: DEPLOYMENT_SETTING_ID })
      );
    });

    it("adopts a team wallet's deployment with the wallet the request resolved, for the member who asked and into the project it was filed in", async () => {
      const teamWallet = createOrganizationWallet({ id: 7, address: wallet.address });
      const { service, signerService, walletReaderService, deploymentSettingRepository, deploymentOrganizationActivityService, accepted } = setup({
        wallet: teamWallet,
        filingProjectId: PROJECT_ID,
        onChainVersion: RECORDED_VERSION
      });

      await expect(service.reconcileCreate(accepted)).resolves.toBe(true);

      expect(walletReaderService.getWalletById).toHaveBeenCalledWith(7);
      expect(walletReaderService.getWalletByUserId).not.toHaveBeenCalled();
      expect(deploymentSettingRepository.findOneOfWallet).toHaveBeenCalledWith(teamWallet, ACCEPTED_DSEQ);
      expect(signerService.followUpLandedTx).toHaveBeenCalledWith(teamWallet, [decodeCreateDeploymentMessage(accepted.message)], {
        actingUserId: "user-1",
        filingProjectId: PROJECT_ID
      });
      expect(deploymentOrganizationActivityService.recordCreated).toHaveBeenCalledWith({ wallet: teamWallet, dseq: ACCEPTED_DSEQ }, "user-1");
    });

    it("answers not created for a record another member filed under the dseq, reading nothing", async () => {
      const { service, deploymentHttpService, deploymentPresenceService, accepted } = setup({
        definitionFiledBy: "member-2",
        onChainVersion: RECORDED_VERSION
      });

      await expect(service.reconcileCreate(accepted)).resolves.toBe(false);

      expect(deploymentHttpService.findByOwnerAndDseq).not.toHaveBeenCalled();
      expect(deploymentPresenceService.isOnChain).not.toHaveBeenCalled();
    });

    it("refuses a message that creates under another owner than the wallet, reading nothing", async () => {
      const { service, deploymentSettingRepository, deploymentHttpService, accepted } = setup({
        acceptedOwner: "akash1someoneelse",
        onChainVersion: RECORDED_VERSION
      });

      await expect(service.reconcileCreate(accepted)).rejects.toMatchObject({ status: 403, errorCode: "message_signer_mismatch" });

      expect(deploymentSettingRepository.findOneOfWallet).not.toHaveBeenCalled();
      expect(deploymentHttpService.findByOwnerAndDseq).not.toHaveBeenCalled();
    });

    it("answers not created once the compensation has deleted the record, reading nothing", async () => {
      const { service, deploymentHttpService, deploymentPresenceService, accepted } = setup({ definitionDeleted: true });

      await expect(service.reconcileCreate(accepted)).resolves.toBe(false);

      expect(deploymentHttpService.findByOwnerAndDseq).not.toHaveBeenCalled();
      expect(deploymentPresenceService.isOnChain).not.toHaveBeenCalled();
    });

    it("answers not created once the chain proves the deployment absent past the last create sent, adopting nothing", async () => {
      const { service, signerService, deploymentSettingRepository, deploymentPresenceService, accepted } = setup();

      await expect(service.reconcileCreate(accepted)).resolves.toBe(false);

      expect(deploymentSettingRepository.findOneOfWallet).toHaveBeenCalledWith(wallet, ACCEPTED_DSEQ);
      expect(deploymentPresenceService.isOnChain).toHaveBeenCalledWith({
        owner: wallet.address,
        dseq: ACCEPTED_DSEQ,
        recordedAt: new Date(LAST_CREATE_ATTEMPT_AT)
      });
      expect(signerService.followUpLandedTx).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("throws for a later check when the chain holds the deployment but it could not be read at the recorded version", async () => {
      const { service, signerService, deploymentPresenceService, accepted } = setup();
      deploymentPresenceService.isOnChain.mockResolvedValue(true);

      await expect(service.reconcileCreate(accepted)).rejects.toThrow(
        `Deployment ${ACCEPTED_DSEQ} is on chain but could not be read at the version its create recorded`
      );

      expect(signerService.followUpLandedTx).not.toHaveBeenCalled();
    });

    it("throws for a later check when the chain cannot prove the deployment absent yet", async () => {
      const { service, deploymentPresenceService, accepted } = setup();
      const undecidable = new Error("Chain has only reached an earlier block");
      deploymentPresenceService.isOnChain.mockRejectedValue(undecidable);

      await expect(service.reconcileCreate(accepted)).rejects.toBe(undecidable);
    });
  });

  describe("closeByUserIdAndDseq", () => {
    it("checks every refusal before closing and records the close in the caller's activity feed", async () => {
      const { service, signerService, rpcMessageService, activityService } = setup();
      const closeMsg = { typeUrl: "/close", value: MsgCloseDeployment.fromPartial({}) };
      rpcMessageService.getCloseDeploymentMsg.mockReturnValue(closeMsg);

      await expect(service.closeByUserIdAndDseq("user-1", "100")).resolves.toBe(true);

      expect(rpcMessageService.getCloseDeploymentMsg).toHaveBeenCalledWith(wallet.address, "100");
      expect(signerService.assertCanBroadcast).toHaveBeenCalledWith("user-1", [closeMsg]);
      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledWith(wallet, [closeMsg], { actingUserId: "user-1" });
      expect(signerService.assertCanBroadcast.mock.invocationCallOrder[0]).toBeLessThan(signerService.executeDecodedTxByUserWallet.mock.invocationCallOrder[0]);
      expect(activityService.record).toHaveBeenCalledWith({
        ...closedActivityOf({ userId: "user-1", owner: wallet.address, dseq: "100" }),
        organizationId: wallet.organizationId
      });
    });

    it("records nothing when a refusal stops the close", async () => {
      const { service, signerService, activityService } = setup();
      const refusal = createError(402, "Not enough credits");
      signerService.assertCanBroadcast.mockRejectedValue(refusal);

      await expect(service.closeByUserIdAndDseq("user-1", "100")).rejects.toBe(refusal);

      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(activityService.record).not.toHaveBeenCalled();
    });

    it("records nothing and closes nothing when the deployment is already closed", async () => {
      const { service, signerService, activityService } = setup({ onChainState: "closed" });

      await expect(service.closeByUserIdAndDseq("user-1", "100")).resolves.toBe(false);

      expect(signerService.assertCanBroadcast).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(activityService.record).not.toHaveBeenCalled();
    });

    it("records nothing when a concurrent close got there first, since that close records itself", async () => {
      const { service, signerService, deploymentReaderService, activityService } = setup();
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(new Error("deployment already closed"));
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus
        .mockResolvedValueOnce(deploymentData)
        .mockResolvedValueOnce({ ...deploymentData, deployment: { ...deploymentData.deployment, state: "closed" } });

      await expect(service.closeByUserIdAndDseq("user-1", "100")).resolves.toBe(false);

      expect(activityService.record).not.toHaveBeenCalled();
    });

    it("records a close that fails with its reason and still answers with the failure", async () => {
      const { service, signerService, deploymentReaderService, activityService } = setup();
      const failure = createError(400, "Deployment is not open");
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(failure);
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockResolvedValue(deploymentData);

      await expect(service.closeByUserIdAndDseq("user-1", "100")).rejects.toBe(failure);

      expect(activityService.record).toHaveBeenCalledWith({
        ...failedCloseActivityOf({ userId: "user-1", owner: wallet.address, dseq: "100" }, failure),
        organizationId: wallet.organizationId
      });
    });

    it("records the bulk close the close was part of", async () => {
      const { service, activityService } = setup();

      await service.closeByUserIdAndDseq("user-1", "100", { batchId: "batch-1" });

      expect(activityService.record).toHaveBeenCalledWith({
        ...closedActivityOf({ userId: "user-1", owner: wallet.address, dseq: "100", batchId: "batch-1" }),
        organizationId: wallet.organizationId
      });
    });

    it("records the bulk close a failed close was part of", async () => {
      const { service, signerService, deploymentReaderService, activityService } = setup();
      const failure = createError(400, "Deployment is not open");
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(failure);
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockResolvedValue(deploymentData);

      await expect(service.closeByUserIdAndDseq("user-1", "100", { batchId: "batch-1" })).rejects.toBe(failure);

      expect(activityService.record).toHaveBeenCalledWith({
        ...failedCloseActivityOf({ userId: "user-1", owner: wallet.address, dseq: "100", batchId: "batch-1" }, failure),
        organizationId: wallet.organizationId
      });
    });

    it("settles the background close already running for the deployment instead of recording a second entry for the same close", async () => {
      const { service, jobQueueService, activityService } = setup();
      jobQueueService.findPendingJobData.mockResolvedValue({
        userId: "user-1",
        dseq: "100",
        activityId: "background-activity",
        batchId: "batch-1",
        version: 1
      });

      await expect(service.closeByUserIdAndDseq("user-1", "100")).resolves.toBe(true);

      expect(jobQueueService.findPendingJobData).toHaveBeenCalledWith(CloseDeployment, closeDeploymentKeyFor({ userId: "user-1", dseq: "100" }));
      expect(activityService.settle).toHaveBeenCalledWith(
        "background-activity",
        closedActivityOf({ userId: "user-1", owner: wallet.address, dseq: "100", batchId: "batch-1" }),
        {
          from: ["pending", "failed"]
        }
      );
      expect(activityService.record).not.toHaveBeenCalled();
    });

    it("logs a failed settle of the background close's entry and still answers that the deployment closed", async () => {
      const { service, jobQueueService, activityService, logger } = setup();
      const settleFailure = new Error("connection reset");
      jobQueueService.findPendingJobData.mockResolvedValue({ userId: "user-1", dseq: "100", activityId: "background-activity", version: 1 });
      activityService.settle.mockRejectedValue(settleFailure);

      await expect(service.closeByUserIdAndDseq("user-1", "100")).resolves.toBe(true);

      expect(logger.error).toHaveBeenCalledWith({
        event: "BACKGROUND_CLOSE_SETTLE_FAILED",
        userId: "user-1",
        dseq: "100",
        activityId: "background-activity",
        error: settleFailure
      });
      expect(activityService.record).not.toHaveBeenCalled();
      expect(activityService.open).not.toHaveBeenCalled();
    });

    it("looks for a background close before closing, so one that finishes during the close is still joined rather than doubled", async () => {
      const { service, signerService, jobQueueService } = setup();

      await service.closeByUserIdAndDseq("user-1", "100");

      expect(jobQueueService.findPendingJobData.mock.invocationCallOrder[0]).toBeLessThan(
        signerService.executeDecodedTxByUserWallet.mock.invocationCallOrder[0]
      );
    });

    it("records nothing for a failed close while a background close of the deployment carries on, since that close settles its own entry", async () => {
      const { service, signerService, deploymentReaderService, jobQueueService, activityService } = setup();
      const failure = createError(400, "Deployment is not open");
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(failure);
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockResolvedValue(deploymentData);
      jobQueueService.findPendingJobData.mockResolvedValue({ userId: "user-1", dseq: "100", activityId: "background-activity", version: 1 });

      await expect(service.closeByUserIdAndDseq("user-1", "100")).rejects.toBe(failure);

      expect(activityService.record).not.toHaveBeenCalled();
      expect(activityService.open).not.toHaveBeenCalled();
      expect(activityService.settle).not.toHaveBeenCalled();
    });

    it("opens a close left undecided as pending with a check on it in one transaction, and still answers with the failure", async () => {
      const { service, signerService, deploymentReaderService, txService, activityService, jobQueueService } = setup();
      vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00.000Z"), toFake: ["Date"] });
      const undecided = new TxOutcomeUnknownError("ABCDEF");
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(undecided);
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockResolvedValue(deploymentData);
      jobQueueService.enqueue.mockImplementation(async () => {
        expect(txService.transaction).toHaveBeenCalledTimes(1);
        return "reconcile-job-1";
      });

      await expect(service.closeByUserIdAndDseq("user-1", "100", { batchId: "batch-1" })).rejects.toBe(undecided);

      const [[opened]] = activityService.open.mock.calls;
      expect(opened).toEqual({
        id: expect.any(String),
        ...failedCloseActivityOf({ userId: "user-1", owner: wallet.address, dseq: "100", batchId: "batch-1" }, undecided),
        organizationId: wallet.organizationId
      });
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(
        new ReconcileDeploymentClose({ userId: "user-1", owner: wallet.address, dseq: "100", activityId: opened.id, batchId: "batch-1" }),
        reconcileDeploymentCloseOptionsFor(opened.id, new Date("2026-01-01T00:00:00.000Z"))
      );
      expect(activityService.record).not.toHaveBeenCalled();
    });

    it("still answers with the failure of a close left undecided when it cannot be recorded", async () => {
      const { service, signerService, deploymentReaderService, activityService, logger } = setup();
      const undecided = new TxOutcomeUnknownError("ABCDEF");
      const recordFailure = new Error("connection reset");
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(undecided);
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockResolvedValue(deploymentData);
      activityService.open.mockRejectedValue(recordFailure);

      await expect(service.closeByUserIdAndDseq("user-1", "100")).rejects.toBe(undecided);

      expect(logger.error).toHaveBeenCalledWith({ event: "UNDECIDED_CLOSE_RECORD_FAILED", userId: "user-1", dseq: "100", error: recordFailure });
    });

    it("leaves a close left undecided to the close of the deployment already holding its entry, and still answers with the failure", async () => {
      const { service, signerService, deploymentReaderService, activityService, logger } = setup();
      const undecided = new TxOutcomeUnknownError("ABCDEF");
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(undecided);
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockResolvedValue(deploymentData);
      activityService.open.mockRejectedValue(createUniqueViolation(ACTIVITIES_DEDUPE_KEY_INDEX));

      await expect(service.closeByUserIdAndDseq("user-1", "100")).rejects.toBe(undecided);

      expect(logger.error).not.toHaveBeenCalled();
      expect(activityService.record).not.toHaveBeenCalled();
    });

    it("reads the deployment once before closing it", async () => {
      const { service, deploymentReaderService } = setup();

      await service.closeByUserIdAndDseq("user-1", "100");

      expect(deploymentReaderService.findByWalletAndDseqWithoutProviderStatus).toHaveBeenCalledTimes(1);
      expect(deploymentReaderService.findByWalletAndDseqWithoutProviderStatus).toHaveBeenCalledWith(wallet, "100");
    });
  });

  describe("closeInBackgroundByUserIdAndDseq", () => {
    it("checks every refusal, then queues the close and opens its pending activity in one transaction", async () => {
      const { service, signerService, rpcMessageService, txService, jobQueueService, activityService } = setup();
      const closeMsg = { typeUrl: "/close", value: MsgCloseDeployment.fromPartial({}) };
      rpcMessageService.getCloseDeploymentMsg.mockReturnValue(closeMsg);
      activityService.open.mockImplementation(async () => {
        expect(txService.transaction).toHaveBeenCalledTimes(1);
      });

      const queued = await service.closeInBackgroundByUserIdAndDseq("user-1", "100");

      expect(signerService.assertCanBroadcast).toHaveBeenCalledWith("user-1", [closeMsg]);
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new CloseDeployment({ userId: "user-1", dseq: "100", activityId: queued!.activityId }), {
        singletonKey: closeDeploymentKeyFor({ userId: "user-1", dseq: "100" }),
        ...CLOSE_DEPLOYMENT_RETRY_OPTIONS
      });
      expect(activityService.open).toHaveBeenCalledWith({
        id: queued!.activityId,
        userId: "user-1",
        organizationId: wallet.organizationId,
        type: "deployment_close",
        status: "pending",
        initiator: "user",
        meta: { dseq: "100" },
        dedupeKey: "deployment_close.akash1testaddr.100"
      });
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("hands the bulk close the close is part of to its job and its pending activity", async () => {
      const { service, jobQueueService, activityService } = setup();

      const queued = await service.closeInBackgroundByUserIdAndDseq("user-1", "100", { batchId: "batch-1" });

      expect(jobQueueService.enqueue).toHaveBeenCalledWith(
        new CloseDeployment({ userId: "user-1", dseq: "100", activityId: queued!.activityId, batchId: "batch-1" }),
        expect.anything()
      );
      expect(activityService.open).toHaveBeenCalledWith(expect.objectContaining({ meta: { dseq: "100", batchId: "batch-1" } }));
    });

    it("names the organization's wallet on the close, since the job cannot find it from the user", async () => {
      const { service, jobQueueService, walletReaderService } = setup();
      walletReaderService.getWalletByUserId.mockResolvedValue({ ...wallet, id: 77, userId: null, organizationId: "organization-1" });

      const queued = await service.closeInBackgroundByUserIdAndDseq("user-1", "100");

      expect(jobQueueService.enqueue).toHaveBeenCalledWith(
        new CloseDeployment({ userId: "user-1", dseq: "100", activityId: queued!.activityId, walletId: 77 }),
        expect.anything()
      );
    });

    it("opens a team deployment's close in the acting member's feed under the organization wallet's key", async () => {
      const { service, activityService, walletReaderService } = setup();
      walletReaderService.getWalletByUserId.mockResolvedValue({ ...wallet, id: 77, userId: null, organizationId: "organization-1", address: "akash1team" });

      await service.closeInBackgroundByUserIdAndDseq("user-1", "100");

      expect(activityService.open).toHaveBeenCalledWith(expect.objectContaining({ userId: "user-1", dedupeKey: "deployment_close.akash1team.100" }));
    });

    it("follows a recorded close of a team deployment by the organization wallet's key, looked up in the caller's own feed", async () => {
      const { service, activityService, walletReaderService } = setup();
      walletReaderService.getWalletByUserId.mockResolvedValue({ ...wallet, id: 77, userId: null, organizationId: "organization-1", address: "akash1team" });
      activityService.open.mockRejectedValue(createUniqueViolation(ACTIVITIES_DEDUPE_KEY_INDEX));
      activityService.findByDedupeKey.mockResolvedValue(createActivity({ userId: "user-1", status: "pending", dedupeKey: "deployment_close.akash1team.100" }));

      await service.closeInBackgroundByUserIdAndDseq("user-1", "100");

      expect(activityService.findByDedupeKey).toHaveBeenCalledWith("user-1", "deployment_close.akash1team.100");
    });

    it("signs nothing and resolves no other wallet when it follows a recorded close", async () => {
      const { service, activityService, walletReaderService, signerService } = setup();
      activityService.open.mockRejectedValue(createUniqueViolation(ACTIVITIES_DEDUPE_KEY_INDEX));
      activityService.findByDedupeKey.mockResolvedValue(
        createActivity({ userId: "user-1", status: "pending", dedupeKey: "deployment_close.akash1testaddr.100" })
      );

      await service.closeInBackgroundByUserIdAndDseq("user-1", "100");

      expect(walletReaderService.getWalletByUserId).toHaveBeenCalledTimes(1);
      expect(walletReaderService.getWalletByUserId).toHaveBeenCalledWith("user-1");
      expect(walletReaderService.getWalletById).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("queues a check on what became of the close in the same transaction, so a close whose job is lost still settles", async () => {
      const { service, txService, jobQueueService } = setup();
      vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00.000Z"), toFake: ["Date"] });
      jobQueueService.enqueue.mockImplementation(async job => {
        expect(txService.transaction).toHaveBeenCalledTimes(1);
        return job instanceof CloseDeployment ? "close-job-1" : "reconcile-job-1";
      });

      const queued = await service.closeInBackgroundByUserIdAndDseq("user-1", "100", { batchId: "batch-1" });

      expect(jobQueueService.enqueue).toHaveBeenCalledWith(
        new ReconcileDeploymentClose({
          userId: "user-1",
          owner: wallet.address,
          dseq: "100",
          activityId: queued!.activityId,
          batchId: "batch-1",
          closeJobId: "close-job-1"
        }),
        reconcileDeploymentCloseOptionsFor(queued!.activityId, new Date("2026-01-01T00:00:00.000Z"))
      );
    });

    it("queues no check when it joins the close already in flight", async () => {
      const { service, jobQueueService } = setup();
      jobQueueService.enqueue.mockResolvedValue(null);
      jobQueueService.findPendingJobData.mockResolvedValue({ userId: "user-1", dseq: "100", activityId: "in-flight-activity", version: 1 });

      await service.closeInBackgroundByUserIdAndDseq("user-1", "100");

      expect(jobQueueService.enqueue).toHaveBeenCalledTimes(1);
      expect(jobQueueService.enqueue).not.toHaveBeenCalledWith(expect.any(ReconcileDeploymentClose), expect.anything());
    });

    it("queues nothing when a refusal stops the close", async () => {
      const { service, signerService, jobQueueService, activityService } = setup();
      const refusal = createError(402, "Not enough credits");
      signerService.assertCanBroadcast.mockRejectedValue(refusal);

      await expect(service.closeInBackgroundByUserIdAndDseq("user-1", "100")).rejects.toBe(refusal);

      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(activityService.open).not.toHaveBeenCalled();
    });

    it("queues nothing for a deployment that is already closed", async () => {
      const { service, signerService, jobQueueService } = setup({ onChainState: "closed" });

      await expect(service.closeInBackgroundByUserIdAndDseq("user-1", "100")).resolves.toBeUndefined();

      expect(signerService.assertCanBroadcast).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("answers with the activity of the close already in flight instead of queueing a second one", async () => {
      const { service, jobQueueService, activityService } = setup();
      jobQueueService.enqueue.mockResolvedValue(null);
      jobQueueService.findPendingJobData.mockResolvedValue({ userId: "user-1", dseq: "100", activityId: "in-flight-activity", version: 1 });

      await expect(service.closeInBackgroundByUserIdAndDseq("user-1", "100")).resolves.toEqual({ activityId: "in-flight-activity" });

      expect(jobQueueService.findPendingJobData).toHaveBeenCalledWith(CloseDeployment, closeDeploymentKeyFor({ userId: "user-1", dseq: "100" }));
      expect(activityService.open).not.toHaveBeenCalled();
    });

    it("refuses with a 409 when the close in flight finished before its activity could be read", async () => {
      const { service, jobQueueService } = setup();
      jobQueueService.enqueue.mockResolvedValue(null);
      jobQueueService.findPendingJobData.mockResolvedValue(undefined);

      await expect(service.closeInBackgroundByUserIdAndDseq("user-1", "100")).rejects.toMatchObject({
        status: 409,
        message: "This deployment is already being closed"
      });
    });

    it("follows a close of the deployment already recorded as pending instead of queueing a second one", async () => {
      const { service, activityService } = setup();
      const recorded = createActivity({
        userId: "user-1",
        status: "pending",
        meta: { dseq: "100", txHash: "ABCDEF" },
        dedupeKey: "deployment_close.akash1testaddr.100"
      });
      activityService.open.mockRejectedValue(createUniqueViolation(ACTIVITIES_DEDUPE_KEY_INDEX));
      activityService.findByDedupeKey.mockResolvedValue(recorded);

      await expect(service.closeInBackgroundByUserIdAndDseq("user-1", "100")).resolves.toEqual({ activityId: recorded.id });

      expect(activityService.findByDedupeKey).toHaveBeenCalledWith("user-1", "deployment_close.akash1testaddr.100");
    });

    it("answers as for a deployment already closed when a close of it is already recorded as succeeded, Console's own included", async () => {
      const { service, activityService } = setup();
      activityService.open.mockRejectedValue(createUniqueViolation(ACTIVITIES_DEDUPE_KEY_INDEX));
      activityService.findByDedupeKey.mockResolvedValue(
        createActivity({ userId: "user-1", status: "succeeded", initiator: "system", meta: { dseq: "100", reason: "no_lease" } })
      );

      await expect(service.closeInBackgroundByUserIdAndDseq("user-1", "100")).resolves.toBeUndefined();
    });

    it("refuses with a 409 when the close holding the deployment's entry gave it up before it could be read", async () => {
      const { service, activityService } = setup();
      activityService.open.mockRejectedValue(createUniqueViolation(ACTIVITIES_DEDUPE_KEY_INDEX));
      activityService.findByDedupeKey.mockResolvedValue(undefined);

      await expect(service.closeInBackgroundByUserIdAndDseq("user-1", "100")).rejects.toMatchObject({
        status: 409,
        message: "This deployment is already being closed"
      });
    });

    it("lets any other failure to queue the close through", async () => {
      const { service, activityService } = setup();
      const failure = new Error("connection reset");
      activityService.open.mockRejectedValue(failure);

      await expect(service.closeInBackgroundByUserIdAndDseq("user-1", "100")).rejects.toBe(failure);

      expect(activityService.findByDedupeKey).not.toHaveBeenCalled();
    });
  });

  describe("close", () => {
    it("asks no provider for a lease status when deciding whether to close", async () => {
      const { service, deploymentReaderService } = setup();

      await service.close(wallet, "100", { actingUserId: "user-1" });

      expect(deploymentReaderService.findByWalletAndDseqWithoutProviderStatus).toHaveBeenCalledWith(wallet, "100");
      expect(deploymentReaderService.findByWalletAndDseq).not.toHaveBeenCalled();
    });

    it("asks no provider for a lease status when re-reading a failed close", async () => {
      const { service, signerService, deploymentReaderService } = setup();
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(new Error("close boom"));

      await expect(service.close(wallet, "100", { actingUserId: "user-1" })).rejects.toThrow("close boom");

      expect(deploymentReaderService.findByWalletAndDseqWithoutProviderStatus).toHaveBeenCalledTimes(2);
      expect(deploymentReaderService.findByWalletAndDseq).not.toHaveBeenCalled();
    });

    it("closes deployment by wallet and dseq", async () => {
      const { service, signerService, rpcMessageService } = setup();
      const closeMsg = { typeUrl: "/close", value: MsgCloseDeployment.fromPartial({}) };
      rpcMessageService.getCloseDeploymentMsg.mockReturnValue(closeMsg);

      await expect(service.close(wallet, "100", { actingUserId: "user-1" })).resolves.toBe(true);

      expect(rpcMessageService.getCloseDeploymentMsg).toHaveBeenCalledWith(wallet.address, "100");
      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledWith(wallet, [closeMsg], { actingUserId: "user-1" });
    });

    it("hands the signer the reason the console closes a deployment on its own", async () => {
      const { service, signerService, rpcMessageService } = setup();
      const closeMsg = { typeUrl: "/close", value: MsgCloseDeployment.fromPartial({}) };
      rpcMessageService.getCloseDeploymentMsg.mockReturnValue(closeMsg);

      await service.close(wallet, "100", { reason: "runtime_limit_reached" });

      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledWith(wallet, [closeMsg], { consoleClose: { reason: "runtime_limit_reached" } });
    });

    it("writes nothing to the activity feed, which each caller of a close decides on for itself", async () => {
      const { service, activityService } = setup();

      await service.close(wallet, "100", { reason: "runtime_limit_reached" });

      expect(activityService.record).not.toHaveBeenCalled();
      expect(activityService.open).not.toHaveBeenCalled();
      expect(activityService.settle).not.toHaveBeenCalled();
    });

    it("does not broadcast a close tx when the deployment is already closed", async () => {
      const { service, signerService, rpcMessageService, deploymentReaderService } = setup();
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockResolvedValue({
        ...deploymentData,
        deployment: { ...deploymentData.deployment, state: "closed" }
      });

      await expect(service.close(wallet, "100", { actingUserId: "user-1" })).resolves.toBe(false);

      expect(rpcMessageService.getCloseDeploymentMsg).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("checks that the member may still sign right before it signs the close of an open deployment", async () => {
      const { service, signerService } = setup();
      const assertMayStillSign = vi.fn().mockResolvedValue(undefined);

      await expect(service.close(wallet, "100", { actingUserId: "user-1", assertMayStillSign })).resolves.toBe(true);

      expect(assertMayStillSign).toHaveBeenCalledTimes(1);
      expect(assertMayStillSign.mock.invocationCallOrder[0]).toBeLessThan(signerService.executeDecodedTxByUserWallet.mock.invocationCallOrder[0]);
      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledWith(wallet, expect.any(Array), { actingUserId: "user-1" });
    });

    it("signs nothing when the member may no longer sign", async () => {
      const { service, signerService, deploymentReaderService } = setup();
      const refusal = new Error("access revoked");

      await expect(service.close(wallet, "100", { actingUserId: "user-1", assertMayStillSign: vi.fn().mockRejectedValue(refusal) })).rejects.toBe(refusal);

      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(deploymentReaderService.findByWalletAndDseqWithoutProviderStatus).toHaveBeenCalledTimes(1);
    });

    it("reports a deployment already closed without checking whether the member may still sign", async () => {
      const { service, deploymentReaderService } = setup();
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockResolvedValue({
        ...deploymentData,
        deployment: { ...deploymentData.deployment, state: "closed" }
      });
      const assertMayStillSign = vi.fn().mockRejectedValue(new Error("access revoked"));

      await expect(service.close(wallet, "100", { actingUserId: "user-1", assertMayStillSign })).resolves.toBe(false);

      expect(assertMayStillSign).not.toHaveBeenCalled();
    });

    it("reports a close it did not make when a re-read shows the deployment already closed", async () => {
      const { service, signerService, deploymentReaderService } = setup();
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(new Error("deployment already closed"));
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus
        .mockResolvedValueOnce(deploymentData)
        .mockResolvedValueOnce({ ...deploymentData, deployment: { ...deploymentData.deployment, state: "closed" } });

      await expect(service.close(wallet, "100", { actingUserId: "user-1" })).resolves.toBe(false);
    });

    it("re-throws the original close error when a re-read shows the deployment is still open", async () => {
      const { service, signerService, deploymentReaderService } = setup();
      const closeError = new Error("close boom");
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(closeError);
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockResolvedValue(deploymentData);

      await expect(service.close(wallet, "100", { actingUserId: "user-1" })).rejects.toBe(closeError);
    });

    it("re-throws the original close error when the post-failure re-read also fails", async () => {
      const { service, signerService, deploymentReaderService } = setup();
      const closeError = new Error("close boom");
      signerService.executeDecodedTxByUserWallet.mockRejectedValue(closeError);
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus
        .mockResolvedValueOnce(deploymentData)
        .mockRejectedValueOnce(new Error("indexer unavailable"));

      await expect(service.close(wallet, "100", { actingUserId: "user-1" })).rejects.toBe(closeError);
    });
  });

  describe("updateByUserIdAndDseq", () => {
    it("writes nothing to an organization's deployment outside the caller's projects", async () => {
      const { service, signerService, walletReaderService, deploymentSettingRepository, sdlSecretsService } = setup();
      walletReaderService.getWalletByUserId.mockResolvedValue({ ...wallet, userId: null, organizationId: "organization-1" });
      signerService.filedUserIdOf.mockRejectedValue(createError(403, "outside"));

      await expect(service.updateByUserIdAndDseq("user-1", "100", { sdl: "valid-sdl" })).rejects.toMatchObject({ status: 403 });

      expect(sdlSecretsService.sealForStorage).not.toHaveBeenCalled();
      expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
    });

    it("records an organization's deployment under the member who filed it, sealed for the team its wallet belongs to", async () => {
      const { service, walletReaderService, deploymentSettingRepository, sdlSecretsService, signerService } = setup();
      walletReaderService.getWalletByUserId.mockResolvedValue({ ...wallet, userId: null, organizationId: "organization-1" });
      signerService.filedUserIdOf.mockResolvedValue("filer-1");

      await service.updateByUserIdAndDseq("user-1", "100", { sdl: "valid-sdl" });

      expect(sdlSecretsService.sealForStorage).toHaveBeenCalledWith(expect.objectContaining({ userId: "filer-1", teamId: "organization-1", dseq: "100" }));
      expect(deploymentSettingRepository.upsertDefinition).toHaveBeenCalledWith(expect.objectContaining({ userId: "filer-1", dseq: "100" }));
    });

    it("asks no provider for a lease status it discards before sending the manifest", async () => {
      const { service, deploymentReaderService } = setup();

      await service.updateByUserIdAndDseq("user-1", "100", { sdl: "valid-sdl" });

      expect(deploymentReaderService.findWithGroupSpecsByWalletAndDseq).toHaveBeenCalledWith(expect.anything(), "100");
      expect(deploymentReaderService.findByWalletAndDseq).toHaveBeenCalledTimes(1);
    });

    it("sends update tx when manifest hash differs", async () => {
      const { service, signerService, rpcMessageService, deploymentReaderService } = setup();
      const staleDeployment = {
        ...deploymentData,
        deployment: { ...deploymentData.deployment, hash: "stale-hash" }
      };
      deploymentReaderService.findWithGroupSpecsByWalletAndDseq.mockResolvedValue({ deployment: staleDeployment, groupSpecs: null });
      const updateMsg = { typeUrl: "/update", value: MsgUpdateDeployment.fromPartial({}) };
      rpcMessageService.getUpdateDeploymentMsg.mockReturnValue(updateMsg);

      const result = await service.updateByUserIdAndDseq("user-1", "100", { sdl: "valid-sdl" });

      expect(rpcMessageService.getUpdateDeploymentMsg).toHaveBeenCalledWith(expect.objectContaining({ owner: wallet.address, dseq: "100" }));
      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledWith(wallet, [updateMsg], { actingUserId: "user-1" });
      expect(result).toBe(deploymentData);
    });

    it("records the name the update supplies", async () => {
      const { service, deploymentSettingRepository } = setup();

      await service.updateByUserIdAndDseq("user-1", "100", { sdl: "valid-sdl", name: "renamed" });

      expect(deploymentSettingRepository.upsertDefinition).toHaveBeenCalledWith(expect.objectContaining({ name: "renamed" }));
    });

    it("names no name for an update that supplies none, leaving the one already recorded", async () => {
      const { service, deploymentSettingRepository } = setup();

      await service.updateByUserIdAndDseq("user-1", "100", { sdl: "valid-sdl" });

      expect(deploymentSettingRepository.upsertDefinition).toHaveBeenCalledWith(expect.objectContaining({ name: undefined }));
    });

    it("enqueues no compensation for an update, whose deployment the chain has already answered for", async () => {
      const { service, jobQueueService } = setup();

      await service.updateByUserIdAndDseq("user-1", "100", { sdl: "valid-sdl" });

      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(jobQueueService.cancelCreatedBy).not.toHaveBeenCalled();
    });

    it("starts the trial workload probes over once every provider holds the new manifest", async () => {
      const { service, probeJobService, providerService } = setup({ isTrialing: true });

      await service.updateByUserIdAndDseq("user-1", "100", { sdl: "valid-sdl" });

      expect(probeJobService.restartForUpdatedDeployment).toHaveBeenCalledWith({ walletId: wallet.id, dseq: "100", updatedAt: expect.any(Date) });
      expect(providerService.sendManifest.mock.invocationCallOrder[0]).toBeLessThan(probeJobService.restartForUpdatedDeployment.mock.invocationCallOrder[0]);
    });

    it("leaves the probe schedule alone for an established wallet", async () => {
      const { service, probeJobService } = setup();

      await service.updateByUserIdAndDseq("user-1", "100", { sdl: "valid-sdl" });

      expect(probeJobService.restartForUpdatedDeployment).not.toHaveBeenCalled();
    });

    it("reads the gpus again for any wallet once every provider holds the new manifest", async () => {
      const { service, leaseGpuDetectionJobService, providerService } = setup();

      await service.updateByUserIdAndDseq("user-1", "100", { sdl: "valid-sdl" });

      expect(leaseGpuDetectionJobService.restartForUpdatedDeployment).toHaveBeenCalledWith({ walletId: wallet.id, dseq: "100", updatedAt: expect.any(Date) });
      expect(providerService.sendManifest.mock.invocationCallOrder[0]).toBeLessThan(
        leaseGpuDetectionJobService.restartForUpdatedDeployment.mock.invocationCallOrder[0]
      );
    });

    it("still answers the update when the gpu read cannot be restarted", async () => {
      const { service, leaseGpuDetectionJobService, logger } = setup();
      leaseGpuDetectionJobService.restartForUpdatedDeployment.mockRejectedValue(new Error("queue down"));

      const result = await service.updateByUserIdAndDseq("user-1", "100", { sdl: "valid-sdl" });

      expect(result).toBe(deploymentData);
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "LEASE_GPU_DETECTION_RESTART_FAILED", userId: "user-1", dseq: "100" }));
    });

    it("still answers the update when the probes cannot be restarted", async () => {
      const { service, probeJobService, logger } = setup({ isTrialing: true });
      probeJobService.restartForUpdatedDeployment.mockRejectedValue(new Error("queue down"));

      const result = await service.updateByUserIdAndDseq("user-1", "100", { sdl: "valid-sdl" });

      expect(result).toBe(deploymentData);
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "TRIAL_WORKLOAD_PROBE_RESTART_FAILED", userId: "user-1", dseq: "100" }));
    });

    it("skips update tx when manifest hash matches", async () => {
      const { service, signerService, rpcMessageService } = setup({ manifestVersion: new Uint8Array([1, 2, 3]) });

      await service.updateByUserIdAndDseq("user-1", "100", { sdl: "valid-sdl" });

      expect(rpcMessageService.getUpdateDeploymentMsg).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("throws 400 when a sdl reference cannot be resolved", async () => {
      const { service, sdlService, providerService } = setup();
      sdlService.generateResolvedManifest.mockResolvedValue({
        ok: false,
        value: [{ message: 'no value supplied for SDL Reference "ac-secret://TOKEN"' }]
      } as any);

      await expect(service.updateByUserIdAndDseq("user-1", "100", { sdl: "valid-sdl" })).rejects.toMatchObject({ status: 400 });
      expect(providerService.sendManifest).not.toHaveBeenCalled();
    });

    it("answers 400 before recording, broadcasting or pushing anything when no service exposes a port globally", async () => {
      const { service, sdlService, deploymentSettingRepository, signerService, providerService } = setup();
      sdlService.generateResolvedManifest.mockResolvedValue({ ok: true, value: { manifest: INTERNAL_ONLY_MANIFEST, manifestVersion: new Uint8Array(0) } });

      await expect(service.updateByUserIdAndDseq("user-1", "100", { sdl: "valid-sdl" })).rejects.toMatchObject({
        status: 400,
        message: NO_GLOBAL_EXPOSURE_REFUSAL
      });

      expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(providerService.sendManifest).not.toHaveBeenCalled();
    });

    it("answers a bad reference with 400 even for a deployment it cannot find", async () => {
      const { service, sdlService, deploymentReaderService } = setup();
      sdlService.generateResolvedManifest.mockResolvedValue({ ok: false, value: [{ message: "no value supplied" }] } as any);
      deploymentReaderService.findByWalletAndDseq.mockRejectedValue(new NotFound("Deployment not found"));

      await expect(service.updateByUserIdAndDseq("user-1", "100", { sdl: "valid-sdl" })).rejects.toMatchObject({ status: 400 });
    });

    it("sends the providers the manifest built from the resolved sdl", async () => {
      const { service, providerService } = setup();
      providerService.toProviderAuth.mockResolvedValue({ type: "jwt", token: "test-token" });

      await service.updateByUserIdAndDseq("user-1", "100", { sdl: "valid-sdl" });

      expect(providerService.sendManifest).toHaveBeenCalledWith(expect.objectContaining({ manifest: expect.stringContaining("resolved-group") }));
      expect(providerService.sendManifest).not.toHaveBeenCalledWith(expect.objectContaining({ manifest: expect.stringContaining("test-group") }));
    });

    it("sends manifest to all unique lease providers", async () => {
      const { service, providerService, deploymentReaderService } = setup();
      const deploymentWithMultipleLeases = {
        ...deploymentData,
        leases: [
          { ...deploymentData.leases[0], id: { ...deploymentData.leases[0].id, provider: "provider-1" } },
          { ...deploymentData.leases[0], id: { ...deploymentData.leases[0].id, provider: "provider-2" } },
          { ...deploymentData.leases[0], id: { ...deploymentData.leases[0].id, provider: "provider-1" } }
        ]
      };
      deploymentReaderService.findWithGroupSpecsByWalletAndDseq.mockResolvedValue({ deployment: deploymentWithMultipleLeases, groupSpecs: null });
      providerService.toProviderAuth.mockResolvedValue({ type: "jwt", token: "test-token" });

      await service.updateByUserIdAndDseq("user-1", "100", { sdl: "valid-sdl" });

      expect(providerService.sendManifest).toHaveBeenCalledTimes(2);
      expect(providerService.sendManifest).toHaveBeenCalledWith(expect.objectContaining({ provider: "provider-1" }));
      expect(providerService.sendManifest).toHaveBeenCalledWith(expect.objectContaining({ provider: "provider-2" }));
    });

    it("records the sdl, the manifest version it re-commits and the token it sealed", async () => {
      const { service, deploymentSettingRepository } = setup({ sealedSecrets: SEALED_TOKEN });

      await service.updateByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS });

      expect(deploymentSettingRepository.upsertDefinition).toHaveBeenCalledWith({
        userId: wallet.userId,
        dseq: "100",
        sdl: expect.stringContaining("API_TOKEN=ac-secret://s0_e0"),
        manifestVersion: "BAUG",
        sealedSecrets: SEALED_TOKEN
      });
    });

    it("seals every value of the sdl it was resubmitted, against the dseq it is updating", async () => {
      const { service, sdlSecretsService } = setup();

      await service.updateByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS });

      expect(sdlSecretsService.sealForStorage).toHaveBeenCalledWith({
        userId: wallet.userId,
        teamId: null,
        dseq: "100",
        secrets: { s0_e0: ENV_VALUE, s0_c_username: REGISTRY_USERNAME, s0_c_password: REGISTRY_PASSWORD }
      });
    });

    it("states an absent token rather than leaving the create's beside an sdl that no longer references it", async () => {
      const { service, deploymentSettingRepository } = setup({ sealedSecrets: null });

      await service.updateByUserIdAndDseq("user-1", "100", { sdl: SDL_WITHOUT_SECRETS });

      expect(deploymentSettingRepository.upsertDefinition).toHaveBeenCalledWith(expect.objectContaining({ sealedSecrets: null }));
    });

    it("seals only after everything that could still refuse the update has run", async () => {
      const { service, sdlSecretsService, deploymentReaderService } = setup();
      deploymentReaderService.findWithGroupSpecsByWalletAndDseq.mockRejectedValue(new NotFound("Deployment not found"));

      await expect(service.updateByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS })).rejects.toMatchObject({ status: 404 });

      expect(sdlSecretsService.sealForStorage).not.toHaveBeenCalled();
    });

    it("refuses an sdl that changes the deployment's resources before sealing, recording or broadcasting anything", async () => {
      const { service, sdlSecretsService, deploymentSettingRepository, signerService, providerService } = setup({
        onChainGroupSpecs: [createDeploymentInfoGroupSeed({ name: "dcloud" }).group_spec]
      });

      await expect(service.updateByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS })).rejects.toMatchObject({
        status: 422,
        errorCode: "deployment_resources_changed",
        message: expect.stringContaining('group "resolved-group"')
      });

      expect(sdlSecretsService.sealForStorage).not.toHaveBeenCalled();
      expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(providerService.sendManifest).not.toHaveBeenCalled();
    });

    it("updates a deployment the chain could not describe, leaving the resources to the provider", async () => {
      const { service, deploymentSettingRepository, providerService } = setup({ onChainGroupSpecs: null });

      await service.updateByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS });

      expect(deploymentSettingRepository.upsertDefinition).toHaveBeenCalledTimes(1);
      expect(providerService.sendManifest).toHaveBeenCalledTimes(1);
    });

    it("records nothing and sends no manifest for an update it cannot seal", async () => {
      const { service, sdlSecretsService, deploymentSettingRepository, providerService } = setup();
      sdlSecretsService.sealForStorage.mockRejectedValue(createError(503, "Service temporarily unavailable"));

      await expect(service.updateByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS })).rejects.toMatchObject({ status: 503 });

      expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
      expect(providerService.sendManifest).not.toHaveBeenCalled();
    });

    it("records an sdl carrying none of the submitted env values, referencing a sealed one in each place", async () => {
      const { service, deploymentSettingRepository } = setup();

      await service.updateByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS });

      expect(recordedSdlOf(deploymentSettingRepository)).not.toContain(ENV_VALUE);
      expect(recordedSdlOf(deploymentSettingRepository)).toContain("API_TOKEN=ac-secret://s0_e0");
    });

    it("records an sdl referencing both halves of the submitted registry credentials and carrying neither", async () => {
      const { service, deploymentSettingRepository } = setup();

      await service.updateByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS });

      expect(recordedSdlOf(deploymentSettingRepository)).not.toContain(REGISTRY_PASSWORD);
      expect(recordedSdlOf(deploymentSettingRepository)).not.toContain(REGISTRY_USERNAME);
      expect(recordedSdlOf(deploymentSettingRepository)).toContain("username: ac-secret://s0_c_username");
      expect(recordedSdlOf(deploymentSettingRepository)).toContain("password: ac-secret://s0_c_password");
    });

    it("records the definition even when the manifest version already matches the chain", async () => {
      const { service, signerService, deploymentSettingRepository } = setup({ manifestVersion: new Uint8Array([1, 2, 3]) });

      await service.updateByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS });

      expect(deploymentSettingRepository.upsertDefinition).toHaveBeenCalledWith(expect.objectContaining({ dseq: "100", manifestVersion: "AQID" }));
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    });

    it("records the definition before it broadcasts or re-sends the manifest", async () => {
      const { service, signerService, providerService, deploymentSettingRepository } = setup();
      deploymentSettingRepository.upsertDefinition.mockRejectedValue(new Error("db down"));

      await expect(service.updateByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS })).rejects.toThrow("db down");

      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(providerService.sendManifest).not.toHaveBeenCalled();
    });

    it("takes no value out of an sdl whose anchors expand it past the largest submittable sdl", async () => {
      const { service, deploymentSettingRepository, sdlSecretsDerivationService } = setup();
      const derive = vi.spyOn(sdlSecretsDerivationService, "derive");

      await expect(service.updateByUserIdAndDseq("user-1", "100", { sdl: SDL_ALIASING_ONE_SCALAR })).rejects.toMatchObject({ status: 400 });

      expect(derive).not.toHaveBeenCalled();
      expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
    });

    it("rejects an sdl too large to store without touching the deployment", async () => {
      const { service, signerService, providerService, deploymentSettingRepository } = setup();

      await expect(service.updateByUserIdAndDseq("user-1", "100", { sdl: SDL_TOO_LONG_WITHOUT_ALIASES })).rejects.toMatchObject({ status: 400 });

      expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(providerService.sendManifest).not.toHaveBeenCalled();
    });

    it("reports a failure to record the definition without logging the sdl", async () => {
      const { service, deploymentSettingRepository, logger } = setup();
      deploymentSettingRepository.upsertDefinition.mockRejectedValue(new Error("db down"));

      await expect(service.updateByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS })).rejects.toThrow("db down");

      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_DEFINITION_PERSISTENCE_FAILED", dseq: "100" }));
      expect(loggedTextOf(logger)).not.toContain(ENV_VALUE);
      expect(loggedTextOf(logger)).not.toContain("API_TOKEN");
    });

    it("opens no seal for an update carrying none", async () => {
      const { service, sdlSecretsService } = setup();

      await service.updateByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS });

      expect(sdlSecretsService.receive).not.toHaveBeenCalled();
    });

    describe("an update carrying a seal", () => {
      it("records the env values as submitted and seals only the registry credentials", async () => {
        const { service, deploymentSettingRepository, storedSecrets } = setup();

        await service.updateByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS, sealedSecrets: CLIENT_SEAL });

        expect(recordedSdlOf(deploymentSettingRepository)).toContain(`API_TOKEN=${ENV_VALUE}`);
        expect(recordedSdlOf(deploymentSettingRepository)).not.toContain(REGISTRY_PASSWORD);
        expect(storedSecrets()).toEqual({ s0_c_username: REGISTRY_USERNAME, s0_c_password: REGISTRY_PASSWORD });
      });

      it("stores the supplied values beside the credentials it took out, against the dseq it is updating", async () => {
        const supplied = { TOKEN: faker.string.alphanumeric(20) };
        const { service, sdlSecretsService } = setup({ received: supplied });

        await service.updateByUserIdAndDseq("user-1", "100", { sdl: SDL_REFERENCING_A_SUPPLIED_VALUE, sealedSecrets: CLIENT_SEAL });

        expect(sdlSecretsService.sealForStorage).toHaveBeenCalledWith({
          userId: wallet.userId,
          teamId: null,
          dseq: "100",
          secrets: { ...supplied, s0_c_username: REGISTRY_USERNAME, s0_c_password: REGISTRY_PASSWORD }
        });
      });

      it("opens the seal against the submitted sdl and commits the manifest resolved with the values it supplies", async () => {
        const supplied = { TOKEN: faker.string.alphanumeric(20) };
        const { service, sdlSecretsService, sdlService } = setup({ received: supplied });

        await service.updateByUserIdAndDseq("user-1", "100", { sdl: SDL_REFERENCING_A_SUPPLIED_VALUE, sealedSecrets: CLIENT_SEAL });

        expect(sdlSecretsService.receive).toHaveBeenCalledWith(
          expect.objectContaining({ rawSdl: SDL_REFERENCING_A_SUPPLIED_VALUE, sealedSecrets: CLIENT_SEAL })
        );
        expect(sdlService.generateResolvedManifest).toHaveBeenCalledWith(expect.objectContaining({ sdl: SDL_REFERENCING_A_SUPPLIED_VALUE, secrets: supplied }));
      });

      it("refuses a supplied name the console derives for the update, before recording or sending anything", async () => {
        const { service, deploymentSettingRepository, providerService } = setup({ received: { s0_c_password: faker.internet.password() } });

        await expect(service.updateByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS, sealedSecrets: CLIENT_SEAL })).rejects.toMatchObject({
          status: 400,
          message: expect.stringContaining('"s0_c_password" is a name the console derives')
        });

        expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
        expect(providerService.sendManifest).not.toHaveBeenCalled();
      });

      it("refuses a seal whose values do not answer the sdl's references, before recording or sending anything", async () => {
        const { service, sdlSecretsService, deploymentSettingRepository, providerService } = setup();
        sdlSecretsService.receive.mockResolvedValue({ ok: false, value: [mock<ValidationError>({ message: 'no value supplied for "ac-secret://TOKEN"' })] });

        await expect(
          service.updateByUserIdAndDseq("user-1", "100", { sdl: SDL_REFERENCING_A_SUPPLIED_VALUE, sealedSecrets: CLIENT_SEAL })
        ).rejects.toMatchObject({ status: 400, message: expect.stringContaining("ac-secret://TOKEN") });

        expect(deploymentSettingRepository.upsertDefinition).not.toHaveBeenCalled();
        expect(providerService.sendManifest).not.toHaveBeenCalled();
      });
    });
  });

  async function createSpyingOnAccepted<T>(service: DeploymentWriterService, create: () => Promise<T>) {
    const acceptCreate = vi.spyOn(service, "acceptCreate");
    const created = create();
    await created.catch(() => undefined);
    const { accepted } = await (acceptCreate.mock.results[0].value as ReturnType<DeploymentWriterService["acceptCreate"]>);

    return { accepted: accepted as AcceptedDeploymentCreate, created };
  }

  function recordedSdlOf(deploymentSettingRepository: MockProxy<DeploymentSettingRepository>): string {
    const { sdl } = deploymentSettingRepository.upsertDefinition.mock.calls[0][0];
    expect(sdl).not.toBeNull();
    return sdl as string;
  }

  /** Everything a thrown refusal carries, cause chain included, because the error handler logs the whole chain even when the response body carries none of it. */
  function thrownTextOf(thrown: unknown): string {
    const parts: string[] = [];

    for (let current: unknown = thrown; current instanceof Error; current = current.cause) {
      parts.push(current.message, current.stack ?? "", JSON.stringify(current, Object.getOwnPropertyNames(current)));
    }

    return parts.join("");
  }

  /** Everything the logger was handed, flattened, so a test can assert the sdl reached none of it. */
  function loggedTextOf(logger: MockProxy<ReturnType<CreateLogger>>): string {
    return [logger.error, logger.warn, logger.info, logger.debug]
      .flatMap(method => method.mock.calls)
      .map(call => JSON.stringify(call))
      .join("");
  }

  it("creates the logger with the service context", () => {
    const { createLogger } = setup();

    expect(createLogger).toHaveBeenCalledWith({ context: DeploymentWriterService.name });
  });

  describe("patchByUserIdAndDseq", () => {
    const STORED_VERSION = "U1RPUkVEVkVSU0lPTg==";
    const STORED_TOKEN = "stored.token.aaa.bbb.ccc";
    const STORED_SDL = [
      'version: "2.0"',
      "services:",
      "  web:",
      "    image: nginx",
      "    env:",
      "      - API_TOKEN=ac-secret://s0_e0",
      "      - DATABASE_URL=ac-secret://s0_e1",
      "profiles:",
      "  compute:",
      "    web:",
      "      resources:",
      "        cpu:",
      "          units: 0.1",
      "        memory:",
      "          size: 128Mi",
      "        storage:",
      "          - size: 128Mi",
      "  placement:",
      "    dcloud:",
      "      pricing:",
      "        web:",
      "          denom: uakt",
      "          amount: 1000",
      "deployment:",
      "  web:",
      "    dcloud:",
      "      profile: web",
      "      count: 1",
      ""
    ].join("\n");

    /** A deployment created WITH a client seal keeps ordinary env values in the clear, which is the state that made the document-wide derivation reachable. */
    const STORED_SDL_WITH_PLAINTEXT = [
      'version: "2.0"',
      "services:",
      "  web:",
      "    image: nginx",
      "    env:",
      "      - API_TOKEN=ac-secret://s0_e0",
      "  worker:",
      "    image: busybox",
      "    env:",
      "      - LOG_LEVEL=debug",
      "profiles:",
      "  compute:",
      "    web:",
      "      resources:",
      "        cpu:",
      "          units: 0.1",
      "        memory:",
      "          size: 128Mi",
      "        storage:",
      "          - size: 128Mi",
      "    worker:",
      "      resources:",
      "        cpu:",
      "          units: 0.1",
      "        memory:",
      "          size: 128Mi",
      "        storage:",
      "          - size: 128Mi",
      "  placement:",
      "    dcloud:",
      "      pricing:",
      "        web:",
      "          denom: uakt",
      "          amount: 1000",
      "        worker:",
      "          denom: uakt",
      "          amount: 1000",
      "deployment:",
      "  web:",
      "    dcloud:",
      "      profile: web",
      "      count: 1",
      "  worker:",
      "    dcloud:",
      "      profile: worker",
      "      count: 1",
      ""
    ].join("\n");

    describe("a plaintext value the patch never named", () => {
      it("leaves an untouched service's plaintext env value in the clear", async () => {
        const { service, ability, deploymentSettingRepository } = setup({ sdl: STORED_SDL_WITH_PLAINTEXT, held: { s0_e0: "token" } });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "nginx:1.27" } } }, ability);

        const [{ sdl }] = vi.mocked(deploymentSettingRepository.replaceDefinitionIfVersionMatches).mock.calls[0];
        expect(sdl).toContain("LOG_LEVEL=debug");
      });

      it("does not pull an untouched service's value into the token", async () => {
        const { service, ability, sealedFor } = setup({ sdl: STORED_SDL_WITH_PLAINTEXT, held: { s0_e0: "token" } });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "nginx:1.27" } } }, ability);

        expect(sealedFor()).toEqual({ s0_e0: "token" });
      });

      it("leaves a plaintext value in the very service it patched, when the patch did not name that variable", async () => {
        const { service, ability, deploymentSettingRepository } = setup({ sdl: STORED_SDL_WITH_PLAINTEXT, held: { s0_e0: "token" } });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { worker: { image: "busybox:1.36" } } }, ability);

        const [{ sdl }] = vi.mocked(deploymentSettingRepository.replaceDefinitionIfVersionMatches).mock.calls[0];
        expect(sdl).toContain("LOG_LEVEL=debug");
      });

      it("seals a value the patch does write, in that same service", async () => {
        const { service, ability, sealedFor, deploymentSettingRepository } = setup({ sdl: STORED_SDL_WITH_PLAINTEXT, held: { s0_e0: "token" } });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { worker: { env: { LOG_LEVEL: "trace" } } } }, ability);

        const [{ sdl }] = vi.mocked(deploymentSettingRepository.replaceDefinitionIfVersionMatches).mock.calls[0];
        expect(sdl).not.toContain("LOG_LEVEL=trace");
        expect(sdl).toContain("LOG_LEVEL=ac-secret://s1_e0");
        expect(sealedFor()).toEqual({ s0_e0: "token", s1_e0: "trace" });
      });
    });

    describe("a plaintext value the patch writes beside a seal", () => {
      it("stays in the clear, because a caller that seals has said which values are secret, as on create", async () => {
        const { service, ability, deploymentSettingRepository } = setup({ sdl: STORED_SDL_WITH_PLAINTEXT, held: { s0_e0: "token" } });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { worker: { env: { LOG_LEVEL: "trace" } } }, sealedSecrets: CLIENT_SEAL }, ability);

        const [{ sdl }] = vi.mocked(deploymentSettingRepository.replaceDefinitionIfVersionMatches).mock.calls[0];
        expect(sdl).toContain("LOG_LEVEL=trace");
      });

      it("is not pulled into the token", async () => {
        const { service, ability, sealedFor } = setup({ sdl: STORED_SDL_WITH_PLAINTEXT, held: { s0_e0: "token" } });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { worker: { env: { LOG_LEVEL: "trace" } } }, sealedSecrets: CLIENT_SEAL }, ability);

        expect(sealedFor()).toEqual({ s0_e0: "token" });
      });

      it("still takes written registry credentials out of the sdl, which are secret whoever sends them", async () => {
        const { service, ability, deploymentSettingRepository, sealedFor } = setup({ sdl: STORED_SDL_WITH_PLAINTEXT, held: { s0_e0: "token" } });

        await service.patchByUserIdAndDseq(
          "user-1",
          "1234",
          { services: { worker: { credentials: { host: "ghcr.io", username: REGISTRY_USERNAME, password: REGISTRY_PASSWORD } } }, sealedSecrets: CLIENT_SEAL },
          ability
        );

        const [{ sdl }] = vi.mocked(deploymentSettingRepository.replaceDefinitionIfVersionMatches).mock.calls[0];
        expect(sdl).not.toContain(REGISTRY_USERNAME);
        expect(sdl).not.toContain(REGISTRY_PASSWORD);
        expect(Object.values(sealedFor())).toEqual(expect.arrayContaining([REGISTRY_USERNAME, REGISTRY_PASSWORD]));
      });
    });

    describe("a patch that names in secretEnv which written values are secret", () => {
      it("seals the written variable it names and leaves the other written value readable", async () => {
        const { service, ability, sealedFor, deploymentSettingRepository } = setup({ sdl: STORED_SDL_WITH_PLAINTEXT, held: { s0_e0: "token" } });

        await service.patchByUserIdAndDseq(
          "user-1",
          "1234",
          { services: { worker: { env: { LOG_LEVEL: "trace", API_KEY: "written-key" } } }, secretEnv: ["API_KEY"] },
          ability
        );

        const [{ sdl }] = vi.mocked(deploymentSettingRepository.replaceDefinitionIfVersionMatches).mock.calls[0];
        expect(sdl).toContain("LOG_LEVEL=trace");
        expect(sdl).not.toContain("written-key");
        expect(sealedFor()).toEqual({ s0_e0: "token", s1_e1: "written-key" });
      });

      it("leaves every written value readable when it names none", async () => {
        const { service, ability, sealedFor, deploymentSettingRepository } = setup({ sdl: STORED_SDL_WITH_PLAINTEXT, held: { s0_e0: "token" } });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { worker: { env: { LOG_LEVEL: "trace" } } }, secretEnv: [] }, ability);

        const [{ sdl }] = vi.mocked(deploymentSettingRepository.replaceDefinitionIfVersionMatches).mock.calls[0];
        expect(sdl).toContain("LOG_LEVEL=trace");
        expect(sealedFor()).toEqual({ s0_e0: "token" });
      });

      it("seals the written variable it names even when a seal arrives beside it", async () => {
        const { service, ability, deploymentSettingRepository } = setup({ sdl: STORED_SDL_WITH_PLAINTEXT, held: { s0_e0: "token" } });

        await service.patchByUserIdAndDseq(
          "user-1",
          "1234",
          { services: { worker: { env: { LOG_LEVEL: "trace" } } }, secretEnv: ["LOG_LEVEL"], sealedSecrets: CLIENT_SEAL },
          ability
        );

        const [{ sdl }] = vi.mocked(deploymentSettingRepository.replaceDefinitionIfVersionMatches).mock.calls[0];
        expect(sdl).not.toContain("LOG_LEVEL=trace");
      });

      it("answers 400 for a variable the patch does not write, though the stored sdl sets it", async () => {
        const { service, ability, deploymentSettingRepository } = setup({ sdl: STORED_SDL_WITH_PLAINTEXT, held: { s0_e0: "token" } });

        await expect(
          service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "nginx:1.27" } }, secretEnv: ["LOG_LEVEL"] }, ability)
        ).rejects.toMatchObject({
          status: 400,
          message: '"LOG_LEVEL" is listed in secretEnv, but the request sets no environment variable of that name'
        });

        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).not.toHaveBeenCalled();
      });
    });

    describe("the name a re-supplied value ends up stored under", () => {
      it("gives a patched variable a different derived name, since names need only be unique", async () => {
        const { service, ability, sealedFor } = setup({ held: { s0_e0: "token", s0_e1: "kept" } });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { env: { API_TOKEN: "rotated" } } } }, ability);

        const names = Object.keys(sealedFor());
        expect(names).not.toContain("s0_e0");
        expect(Object.values(sealedFor())).toEqual(expect.arrayContaining(["rotated", "kept"]));
      });

      it("drops the name the value used to be stored under from the re-sealed token", async () => {
        const { service, ability, sealedFor } = setup({ held: { s0_e0: "token", s0_e1: "kept" } });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { env: { API_TOKEN: "rotated" } } } }, ability);

        expect(sealedFor()).not.toHaveProperty("s0_e0");
      });

      it("keeps the value of every variable the patch did not name, whatever name it now sits under", async () => {
        const { service, ability, sealedFor } = setup({ held: { s0_e0: "token", s0_e1: "kept" } });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { env: { API_TOKEN: "rotated" } } } }, ability);

        expect(Object.values(sealedFor())).toContain("kept");
      });

      it("records an sdl whose references all resolve against the re-sealed token", async () => {
        const { service, ability, sealedFor, deploymentSettingRepository, sdlReferenceService } = setup({ held: { s0_e0: "token", s0_e1: "kept" } });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { env: { API_TOKEN: "rotated" } } } }, ability);

        const [{ sdl }] = vi.mocked(deploymentSettingRepository.replaceDefinitionIfVersionMatches).mock.calls[0];
        const document = yaml.raw<SDLInput>(sdl);
        expect(sdlReferenceService.substitute(document, { secrets: sealedFor() })).toEqual([]);
      });
    });

    describe("the size of the set it would store", () => {
      it("refuses when the merged set exceeds the count a deployment may carry", async () => {
        const held = Object.fromEntries(Array.from({ length: 2 }, (_, index) => [`s0_e${index}`, "value"]));
        const { service, ability } = setup({ held, maxCount: 1 });

        await expect(service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability)).rejects.toMatchObject({ status: 400 });
      });

      it("measures what it would store, not merely what the request supplied", async () => {
        const { service, ability, sdlSecretsService } = setup({ held: { s0_e0: "a", s0_e1: "b" } });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

        expect(sdlSecretsService.assertStorable).toHaveBeenCalledWith({ s0_e0: "a", s0_e1: "b" }, "stored");
      });

      it("writes nothing when the merged set is refused", async () => {
        const { service, ability, deploymentSettingRepository } = setup({ held: { s0_e0: "a", s0_e1: "b" }, maxCount: 1 });

        await expect(service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability)).rejects.toThrow();
        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).not.toHaveBeenCalled();
      });
    });

    describe("a supplied name the patched sdl does not reference", () => {
      it("refuses it rather than dropping it, naming the name", async () => {
        const { service, ability } = setup({ held: { s0_e0: "a" }, supplied: { s0_eTYPO: "rotated" } });

        await expect(
          service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } }, sealedSecrets: CLIENT_SEAL }, ability)
        ).rejects.toThrow(/s0_eTYPO/);
      });

      it("answers 400", async () => {
        const { service, ability } = setup({ held: { s0_e0: "a" }, supplied: { s0_eTYPO: "rotated" } });

        await expect(
          service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } }, sealedSecrets: CLIENT_SEAL }, ability)
        ).rejects.toMatchObject({
          status: 400
        });
      });

      it("writes nothing", async () => {
        const { service, ability, deploymentSettingRepository } = setup({ held: { s0_e0: "a" }, supplied: { s0_eTYPO: "rotated" } });

        await expect(
          service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } }, sealedSecrets: CLIENT_SEAL }, ability)
        ).rejects.toThrow();
        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).not.toHaveBeenCalled();
      });

      it("still drops a stored name the patched sdl stopped referencing, without complaint", async () => {
        const { service, ability, sealedFor } = setup({ held: { s0_e0: "kept", s0_e1: "orphan" } });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { env: { DATABASE_URL: null } } } }, ability);

        expect(sealedFor()).toEqual({ s0_e0: "kept" });
      });
    });

    it("patches the sdl the console stored rather than one the request carries", async () => {
      const { service, ability, deploymentSettingRepository } = setup();

      await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "nginx:1.27" } } }, ability);

      expect(deploymentSettingRepository.findOneBy).toHaveBeenCalledWith({ userId: "user-1", dseq: "1234" });
    });

    it("records the patched document, carrying the new image", async () => {
      const { service, ability, deploymentSettingRepository } = setup();

      await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "nginx:1.27" } } }, ability);

      expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).toHaveBeenCalledWith(
        expect.objectContaining({ sdl: expect.stringContaining("nginx:1.27") })
      );
    });

    it("keeps every stored value the patched sdl still references", async () => {
      const { service, ability, sealedFor } = setup({ held: { s0_e0: "token", s0_e1: "postgres://db" } });

      await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "nginx:1.27" } } }, ability);

      expect(sealedFor()).toEqual({ s0_e0: "token", s0_e1: "postgres://db" });
    });

    it("overlays a supplied value over the stored one under the same name", async () => {
      const { service, ability, sealedFor } = setup({ held: { s0_e0: "old", s0_e1: "kept" }, supplied: { s0_e0: "rotated" } });

      await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: {} }, sealedSecrets: CLIENT_SEAL }, ability);

      expect(sealedFor()).toEqual({ s0_e0: "rotated", s0_e1: "kept" });
    });

    it("drops a name the patched sdl no longer references", async () => {
      const { service, ability, sealedFor } = setup({ held: { s0_e0: "token", s0_e1: "dropped" } });

      await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { env: { DATABASE_URL: null } } } }, ability);

      expect(sealedFor()).toEqual({ s0_e0: "token" });
    });

    it("opens the stored token under the very deployment and user the row belongs to", async () => {
      const { service, ability, sdlSecretsService } = setup({ held: { s0_e0: "token" } });

      await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "nginx:1.27" } } }, ability);

      expect(sdlSecretsService.openStored).toHaveBeenCalledWith({
        userId: "user-1",
        organizationId: "personal-organization-1",
        dseq: "1234",
        sealedSecrets: STORED_TOKEN
      });
    });

    it("opens the client's seal against the sdl the console stored, which is what it was sealed to", async () => {
      const { service, ability, sdlSecretsService } = setup({ supplied: { s0_e0: "rotated" } });

      await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: {} }, sealedSecrets: CLIENT_SEAL }, ability);

      expect(sdlSecretsService.receiveForMerge).toHaveBeenCalledWith({ rawSdl: STORED_SDL, sealedSecrets: CLIENT_SEAL });
    });

    it("opens the stored token exactly once however many secrets change", async () => {
      const { service, ability, sdlSecretsService } = setup({ held: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`s0_e${i}`, `v${i}`])) });

      await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "nginx:1.27" } } }, ability);

      expect(sdlSecretsService.openStored).toHaveBeenCalledTimes(1);
    });

    it("seals the merged set exactly once", async () => {
      const { service, ability, sdlSecretsService } = setup({ held: { s0_e0: "a", s0_e1: "b" }, supplied: { s0_e0: "c" } });

      await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "nginx:1.27" } } }, ability);

      expect(sdlSecretsService.sealForStorage).toHaveBeenCalledTimes(1);
    });

    it("reaches no key service at all when the deployment holds no token and the patch supplies none", async () => {
      const { service, ability, sdlSecretsService } = setup({
        storedToken: null,
        sdl: STORED_SDL.replace(/ *- API_TOKEN.*\n/, "").replace(/ *- DATABASE_URL.*\n/, "")
      });

      await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "nginx:1.27" } } }, ability);

      expect(sdlSecretsService.openStored).not.toHaveBeenCalled();
      expect(sdlSecretsService.receiveForMerge).not.toHaveBeenCalled();
    });

    describe("a refusal", () => {
      it("answers 404 for a deployment the console recorded no sdl for", async () => {
        const { service, ability } = setup({ setting: undefined });

        await expect(service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability)).rejects.toMatchObject({ status: 404 });
      });

      it("writes nothing when the patch names a service the sdl does not declare", async () => {
        const { service, ability, deploymentSettingRepository } = setup();

        await expect(service.patchByUserIdAndDseq("user-1", "1234", { services: { api: { image: "x" } } }, ability)).rejects.toMatchObject({ status: 400 });
        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).not.toHaveBeenCalled();
      });

      it("spends no key-service call on a patch it refuses structurally", async () => {
        const { service, ability, sdlSecretsService } = setup({ held: { s0_e0: "a" } });

        await expect(service.patchByUserIdAndDseq("user-1", "1234", { services: { api: { image: "x" } } }, ability)).rejects.toThrow();
        expect(sdlSecretsService.openStored).not.toHaveBeenCalled();
        expect(sdlSecretsService.sealForStorage).not.toHaveBeenCalled();
      });

      it("answers 400 and writes or pushes nothing when the patched sdl exposes no port globally", async () => {
        const { service, ability, sdlService, deploymentSettingRepository, providerService } = setup();
        sdlService.generateResolvedManifest.mockResolvedValue({ ok: true, value: { manifest: INTERNAL_ONLY_MANIFEST, manifestVersion: new Uint8Array(0) } });

        await expect(service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability)).rejects.toMatchObject({
          status: 400,
          message: NO_GLOBAL_EXPOSURE_REFUSAL
        });
        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).not.toHaveBeenCalled();
        expect(providerService.sendManifest).not.toHaveBeenCalled();
      });

      it("answers 400 naming the reference it holds no value for", async () => {
        const { service, ability } = setup({
          held: {},
          resolveErrors: [
            {
              schemaPath: "",
              instancePath: "",
              keyword: "sdl-reference",
              params: {},
              message: 'no value supplied for SDL Reference "ac-secret://s0_e0" in service "web"'
            }
          ]
        });

        await expect(service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability)).rejects.toThrow(/ac-secret:\/\/s0_e0/);
      });

      it("writes nothing when a reference resolves to no value", async () => {
        const { service, ability, deploymentSettingRepository } = setup({
          held: {},
          resolveErrors: [{ schemaPath: "", instancePath: "", keyword: "sdl-reference", params: {}, message: "no value" }]
        });

        await expect(service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability)).rejects.toThrow();
        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).not.toHaveBeenCalled();
      });

      it("answers 409 when the version the patch expected is no longer current", async () => {
        const { service, ability } = setup({ written: undefined });

        await expect(
          service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } }, ifManifestVersion: "STALE" }, ability)
        ).rejects.toMatchObject({
          status: 409
        });
      });

      it("names the conflict with a code a client can tell from a seal made against a retired key", async () => {
        const { service, ability } = setup({ written: undefined });

        await expect(
          service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } }, ifManifestVersion: "STALE" }, ability)
        ).rejects.toMatchObject({
          errorCode: "deployment_definition_changed"
        });
      });

      it("sends no manifest to any provider when the write is refused", async () => {
        const { service, ability, providerService } = setup({ written: undefined });

        await expect(
          service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } }, ifManifestVersion: "STALE" }, ability)
        ).rejects.toThrow();
        expect(providerService.sendManifest).not.toHaveBeenCalled();
      });

      it("writes nothing when the stored sdl no longer declares the resources the deployment holds on chain", async () => {
        const { service, ability, sdlSecretsService, deploymentSettingRepository, signerService, providerService } = setup({
          chainHash: "SOMETHING_ELSE",
          onChainGroupSpecs: [createDeploymentInfoGroupSeed({ name: "dcloud" }).group_spec]
        });

        await expect(service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability)).rejects.toMatchObject({
          status: 422,
          errorCode: "deployment_resources_changed",
          message: expect.stringContaining('group "dcloud"')
        });
        expect(sdlSecretsService.sealForStorage).not.toHaveBeenCalled();
        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).not.toHaveBeenCalled();
        expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
        expect(providerService.sendManifest).not.toHaveBeenCalled();
      });
    });

    describe("stored state the console cannot read or store back", () => {
      it("answers a permanent 5xx when the recorded sdl will not parse", async () => {
        const { service, ability } = setup({ sdl: "services: [this is not: valid: yaml" });

        await expect(service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability)).rejects.toMatchObject({
          status: 500,
          errorCode: "stored_sdl_unreadable"
        });
      });

      it("writes nothing when the recorded sdl will not parse", async () => {
        const { service, ability, deploymentSettingRepository } = setup({ sdl: "services: [this is not: valid: yaml" });

        await expect(service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability)).rejects.toThrow();
        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).not.toHaveBeenCalled();
      });

      it("refuses a patched document too large to store, naming the bound", async () => {
        const { service, ability } = setup({ held: {}, sdl: STORED_SDL });

        await expect(
          service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "n".repeat(SDL_MAX_LENGTH + 1) } } }, ability)
        ).rejects.toMatchObject({
          status: 400
        });
      });

      it("writes nothing when the patched document is too large to store", async () => {
        const { service, ability, deploymentSettingRepository } = setup({ held: {}, sdl: STORED_SDL });

        await expect(
          service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "n".repeat(SDL_MAX_LENGTH + 1) } } }, ability)
        ).rejects.toThrow();
        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).not.toHaveBeenCalled();
      });
    });

    describe("a stored token that will not open", () => {
      it("fails with the permanent 5xx rather than a retryable one", async () => {
        const { service, ability } = setup({ openStoredError: createError(500, SECRET_UNREADABLE_ERROR_MESSAGE) });

        await expect(service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability)).rejects.toMatchObject({
          status: 500,
          message: SECRET_UNREADABLE_ERROR_MESSAGE
        });
      });

      it("never overwrites the token it could not read", async () => {
        const { service, ability, deploymentSettingRepository } = setup({ openStoredError: createError(500, SECRET_UNREADABLE_ERROR_MESSAGE) });

        await expect(service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability)).rejects.toThrow();
        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).not.toHaveBeenCalled();
      });

      it("re-seals nothing", async () => {
        const { service, ability, sdlSecretsService } = setup({ openStoredError: createError(500, SECRET_UNREADABLE_ERROR_MESSAGE) });

        await expect(service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability)).rejects.toThrow();
        expect(sdlSecretsService.sealForStorage).not.toHaveBeenCalled();
      });

      it("keeps a key service that is merely unreachable answering its retryable status", async () => {
        const { service, ability } = setup({ openStoredError: createError(503, "Service temporarily unavailable") });

        await expect(service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability)).rejects.toMatchObject({ status: 503 });
      });
    });

    describe("what it commits and pushes", () => {
      it("asks no provider for a lease status it discards before sending the manifest", async () => {
        const { service, ability, deploymentReaderService } = setup();

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

        expect(deploymentReaderService.findWithGroupSpecsByWalletAndDseq).toHaveBeenCalledWith(expect.anything(), "1234");
        expect(deploymentReaderService.findByWalletAndDseq).toHaveBeenCalledTimes(1);
      });

      it("broadcasts an update when the patched manifest version differs from the chain's", async () => {
        const { service, ability, signerService } = setup({ chainHash: "SOMETHING_ELSE" });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

        expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledTimes(1);
      });

      it("broadcasts nothing when the chain already holds the patched version", async () => {
        const { service, ability, signerService } = setup({ chainHash: Buffer.from(new Uint8Array([1, 2, 3])).toString("base64") });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

        expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      });

      it("sends the resolved manifest to each lease provider once", async () => {
        const { service, ability, providerService } = setup({ providers: ["akash1provider", "akash1other"] });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

        expect(providerService.sendManifest).toHaveBeenCalledTimes(2);
      });

      it("returns the manifest version it recorded", async () => {
        const { service, ability } = setup();

        const result = await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

        expect(result.manifestVersion).toBe(Buffer.from(new Uint8Array([1, 2, 3])).toString("base64"));
      });

      it("guards a patch naming no version on the version it read, so a concurrent patch cannot be discarded unseen", async () => {
        const { service, ability, deploymentSettingRepository } = setup();

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).toHaveBeenCalledWith(
          expect.objectContaining({ expectedManifestVersion: STORED_VERSION })
        );
      });

      it("prefers the version the caller named over the one it read", async () => {
        const { service, ability, deploymentSettingRepository } = setup();

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } }, ifManifestVersion: "Q0xJRU5U" }, ability);

        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).toHaveBeenCalledWith(
          expect.objectContaining({ expectedManifestVersion: "Q0xJRU5U" })
        );
      });

      it("guards on nothing when the row records no version to guard on", async () => {
        const { service, ability, deploymentSettingRepository } = setup({ storedVersion: null });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).toHaveBeenCalledWith(
          expect.objectContaining({ expectedManifestVersion: undefined })
        );
      });

      it("resolves the very bytes it recorded", async () => {
        const { service, ability, sdlService, deploymentSettingRepository } = setup();

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "nginx:1.27" } } }, ability);

        const [{ sdl }] = vi.mocked(deploymentSettingRepository.replaceDefinitionIfVersionMatches).mock.calls[0];
        expect(sdlService.generateResolvedManifest).toHaveBeenCalledWith(expect.objectContaining({ sdl }));
      });

      it("reads the row back through the caller's ability between the write and the broadcast", async () => {
        const { service, ability, deploymentSettingRepository, unscopedDeploymentSettingRepository, signerService } = setup({ chainHash: "SOMETHING_ELSE" });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

        expect(unscopedDeploymentSettingRepository.accessibleBy).toHaveBeenLastCalledWith(ability, "read");
        expect(deploymentSettingRepository.findOneBy).toHaveBeenLastCalledWith({ userId: "user-1", dseq: "1234" });
        const readBack = deploymentSettingRepository.findOneBy.mock.invocationCallOrder.at(-1)!;
        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches.mock.invocationCallOrder[0]).toBeLessThan(readBack);
        expect(readBack).toBeLessThan(signerService.executeDecodedTxByUserWallet.mock.invocationCallOrder[0]);
      });

      it("reads an organization's row back under the member who filed it and signs with the organization's wallet for the caller", async () => {
        const { service, ability, deploymentSettingRepository, walletReaderService, signerService } = setup({ chainHash: "SOMETHING_ELSE" });
        const organizationWallet = { ...wallet, userId: null, organizationId: "organization-1" };
        walletReaderService.getWalletByUserId.mockResolvedValue(organizationWallet);
        signerService.filedUserIdOf.mockResolvedValue("filer-1");

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

        expect(deploymentSettingRepository.findOneBy).toHaveBeenLastCalledWith({ userId: "filer-1", dseq: "1234" });
        expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledWith(organizationWallet, expect.any(Array), { actingUserId: "user-1" });
      });

      it("opens the stored token once, applying what it saved from what it already built", async () => {
        const { service, ability, sdlSecretsService, sdlService } = setup({ held: { s0_e0: "token", s0_e1: "kept" } });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "nginx:1.27" } } }, ability);

        expect(sdlSecretsService.openStored).toHaveBeenCalledTimes(1);
        expect(sdlService.generateResolvedManifest).toHaveBeenCalledTimes(1);
      });

      it("logs the patch it saved by its counts and whether it was guarded, as before the split", async () => {
        const { service, ability, logger } = setup({ held: { s0_e0: "token", s0_e1: "kept" } });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "nginx:1.27" } }, ifManifestVersion: STORED_VERSION }, ability);

        expect(logger.info).toHaveBeenCalledWith({
          event: "DEPLOYMENT_PATCH_APPLIED",
          userId: "user-1",
          dseq: "1234",
          patchedServiceCount: 1,
          secretCount: 2,
          guarded: true
        });
      });
    });

    describe("a patch a newer one replaced between its write and its broadcast", () => {
      it("updates nothing on chain and pushes no manifest, the newer patch carrying it", async () => {
        const { service, ability, signerService, providerService } = setup({ chainHash: "SOMETHING_ELSE", replacedBy: "TkVXRVI=" });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

        expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
        expect(providerService.sendManifest).not.toHaveBeenCalled();
      });

      it("restarts neither the probes nor the gpu read, which the newer patch restarts", async () => {
        const { service, ability, probeJobService, leaseGpuDetectionJobService } = setup({ isTrialing: true, replacedBy: "TkVXRVI=" });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

        expect(probeJobService.restartForUpdatedDeployment).not.toHaveBeenCalled();
        expect(leaseGpuDetectionJobService.restartForUpdatedDeployment).not.toHaveBeenCalled();
      });

      it("still answers with the version and the name it saved", async () => {
        const { service, ability } = setup({ replacedBy: "TkVXRVI=" });

        const result = await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } }, name: "renamed" }, ability);

        expect(result).toMatchObject({ name: "renamed", manifestVersion: Buffer.from(new Uint8Array([1, 2, 3])).toString("base64") });
      });

      it("logs the patch it found replaced, naming the deployment", async () => {
        const { service, ability, logger } = setup({ replacedBy: "TkVXRVI=" });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

        expect(logger.info).toHaveBeenCalledWith({ event: "DEPLOYMENT_PATCH_REPLACED", userId: "user-1", dseq: "1234" });
      });
    });

    describe("the trial limits a wallet is still under", () => {
      it("starts a trialing wallet's workload probes over once the patched manifest is pushed", async () => {
        const { service, ability, probeJobService, providerService } = setup({ isTrialing: true });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "nginx:1.27" } } }, ability);

        expect(probeJobService.restartForUpdatedDeployment).toHaveBeenCalledWith({ walletId: 7, dseq: "1234", updatedAt: expect.any(Date) });
        expect(providerService.sendManifest.mock.invocationCallOrder[0]).toBeLessThan(probeJobService.restartForUpdatedDeployment.mock.invocationCallOrder[0]);
      });

      it("leaves an established wallet's probe schedule alone", async () => {
        const { service, ability, probeJobService } = setup({ isTrialing: false });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "nginx:1.27" } } }, ability);

        expect(probeJobService.restartForUpdatedDeployment).not.toHaveBeenCalled();
      });

      it("resolves a trialing wallet's patch under them", async () => {
        const { service, sdlService, ability } = setup({ isTrialing: true });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "nginx:1.27" } } }, ability);

        expect(sdlService.generateResolvedManifest).toHaveBeenCalledWith(expect.objectContaining({ isTrialing: true }));
      });

      it("resolves an established wallet's patch without them", async () => {
        const { service, sdlService, ability } = setup({ isTrialing: false });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "nginx:1.27" } } }, ability);

        expect(sdlService.generateResolvedManifest).toHaveBeenCalledWith(expect.objectContaining({ isTrialing: false }));
      });
    });

    describe("a patch carrying only a name", () => {
      it("writes an organization's deployment under the member who filed it, once the caller's projects reach it", async () => {
        const { service, ability, deploymentSettingRepository, walletReaderService, signerService } = setup({ setting: undefined });
        const organizationWallet = { ...wallet, userId: null, organizationId: "organization-1" };
        walletReaderService.getWalletByUserId.mockResolvedValue(organizationWallet);
        signerService.filedUserIdOf.mockResolvedValue("filer-1");

        await service.patchByUserIdAndDseq("user-1", "1234", { name: "renamed" }, ability);

        expect(signerService.filedUserIdOf).toHaveBeenCalledWith(organizationWallet, "user-1", "1234");
        expect(deploymentSettingRepository.upsertName).toHaveBeenCalledWith({ userId: "filer-1", dseq: "1234", name: "renamed" });
      });

      it("writes nothing to an organization's deployment outside the caller's projects", async () => {
        const { service, ability, deploymentSettingRepository, walletReaderService, signerService } = setup({ setting: undefined });
        walletReaderService.getWalletByUserId.mockResolvedValue({ ...wallet, userId: null, organizationId: "organization-1" });
        signerService.filedUserIdOf.mockRejectedValue(createError(403, "outside"));

        await expect(service.patchByUserIdAndDseq("user-1", "1234", { name: "renamed" }, ability)).rejects.toMatchObject({ status: 403 });

        expect(deploymentSettingRepository.upsertName).not.toHaveBeenCalled();
      });

      it("writes the name against a row that may not exist yet", async () => {
        const { service, ability, deploymentSettingRepository } = setup({ setting: undefined });

        await service.patchByUserIdAndDseq("user-1", "1234", { name: "renamed" }, ability);

        expect(deploymentSettingRepository.upsertName).toHaveBeenCalledWith({ userId: "user-1", dseq: "1234", name: "renamed" });
      });

      it("renames a deployment the console holds no definition for, writing none", async () => {
        const { service, ability, deploymentSettingRepository } = setup({ setting: undefined });

        await service.patchByUserIdAndDseq("user-1", "1234", { name: "renamed" }, ability);

        expect(deploymentSettingRepository.upsertName).toHaveBeenCalledWith({ userId: "user-1", dseq: "1234", name: "renamed" });
        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).not.toHaveBeenCalled();
      });

      it("records a rename of a named deployment in the member's feed and in the organization's", async () => {
        const { service, ability, activityService, deploymentOrganizationActivityService } = setup({ storedName: "web-update" });

        await service.patchByUserIdAndDseq("user-1", "1234", { name: "renamed" }, ability);

        expect(activityService.record).toHaveBeenCalledWith({
          ...renamedActivityOf({ userId: "user-1", dseq: "1234", from: "web-update", to: "renamed" }),
          organizationId: "personal-organization-1"
        });
        expect(deploymentOrganizationActivityService.recordRenamed).toHaveBeenCalledWith(
          { wallet: expect.objectContaining({ id: 7 }), dseq: "1234" },
          "user-1",
          { from: "web-update", to: "renamed" }
        );
      });

      it("reads the name it replaces, as far as the caller may read, from the row of the member who filed the deployment", async () => {
        const { service, ability, unscopedDeploymentSettingRepository, deploymentSettingRepository, signerService } = setup({ storedName: "web-update" });
        signerService.filedUserIdOf.mockResolvedValue("filer-1");

        await service.patchByUserIdAndDseq("user-1", "1234", { name: "renamed" }, ability);

        expect(unscopedDeploymentSettingRepository.accessibleBy).toHaveBeenCalledWith(ability, "read");
        expect(deploymentSettingRepository.findOneBy).toHaveBeenCalledWith({ userId: "filer-1", dseq: "1234" });
      });

      it("records nothing for a deployment the console held no name for, which a browser backfills", async () => {
        const { service, ability, activityService, deploymentOrganizationActivityService } = setup({ storedName: null });

        await service.patchByUserIdAndDseq("user-1", "1234", { name: "renamed" }, ability);

        expect(activityService.record).not.toHaveBeenCalled();
        expect(deploymentOrganizationActivityService.recordRenamed).not.toHaveBeenCalled();
      });

      it("records nothing for a rename to the name it already had", async () => {
        const { service, ability, activityService, deploymentOrganizationActivityService } = setup({ storedName: "renamed" });

        await service.patchByUserIdAndDseq("user-1", "1234", { name: "renamed" }, ability);

        expect(activityService.record).not.toHaveBeenCalled();
        expect(deploymentOrganizationActivityService.recordRenamed).not.toHaveBeenCalled();
      });

      it("broadcasts nothing and pushes no manifest", async () => {
        const { service, ability, signerService, providerService } = setup();

        await service.patchByUserIdAndDseq("user-1", "1234", { name: "renamed" }, ability);

        expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
        expect(providerService.sendManifest).not.toHaveBeenCalled();
      });

      it("answers with the deployment the chain holds and records no manifest version", async () => {
        const { service, ability } = setup();

        const result = await service.patchByUserIdAndDseq("user-1", "1234", { name: "renamed" }, ability);

        expect(result.manifestVersion).toBeUndefined();
        expect(result.deployment).toEqual(expect.objectContaining({ id: { owner: "akash1owner", dseq: "1234" } }));
      });

      it("answers with the name it stored", async () => {
        const { service, ability } = setup();

        const result = await service.patchByUserIdAndDseq("user-1", "1234", { name: "renamed" }, ability);

        expect(result.name).toBe("renamed");
      });

      it("refuses a deployment the chain does not hold, writing no name", async () => {
        const { service, ability, deploymentReaderService, deploymentSettingRepository } = setup();
        deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockRejectedValue(createError(404, "Deployment not found"));

        await expect(service.patchByUserIdAndDseq("user-1", "1234", { name: "renamed" }, ability)).rejects.toMatchObject({ status: 404 });

        expect(deploymentSettingRepository.upsertName).not.toHaveBeenCalled();
      });

      it("reads the deployment without provider statuses, so a rename asks no provider for one", async () => {
        const { service, ability, deploymentReaderService } = setup();

        await service.patchByUserIdAndDseq("user-1", "1234", { name: "renamed" }, ability);

        expect(deploymentReaderService.findByWalletAndDseqWithoutProviderStatus).toHaveBeenCalledWith(expect.anything(), "1234");
        expect(deploymentReaderService.findByWalletAndDseq).not.toHaveBeenCalled();
      });
    });

    describe("a patch carrying no name at all", () => {
      it("takes the definition path rather than the rename one, so it never names a deployment undefined", async () => {
        const { service, ability, deploymentSettingRepository } = setup({ setting: undefined });

        await expect(service.patchByUserIdAndDseq("user-1", "1234", {}, ability)).rejects.toMatchObject({ status: 404 });

        expect(deploymentSettingRepository.upsertName).not.toHaveBeenCalled();
      });
    });

    describe("a patch carrying a name beside services", () => {
      it("records the name with the definition it rewrites", async () => {
        const { service, ability, deploymentSettingRepository } = setup();

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "nginx:1.27" } }, name: "renamed" }, ability);

        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).toHaveBeenCalledWith(expect.objectContaining({ name: "renamed" }));
      });

      it("leaves the recorded name alone for a patch that names none", async () => {
        const { service, ability, deploymentSettingRepository } = setup();

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "nginx:1.27" } } }, ability);

        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).toHaveBeenCalledWith(expect.objectContaining({ name: undefined }));
      });

      it("answers with the name the write recorded", async () => {
        const { service, ability } = setup();

        const result = await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "nginx:1.27" } }, name: "renamed" }, ability);

        expect(result.name).toBe("renamed");
      });

      it("answers with the name the row already carried when the patch names none", async () => {
        const { service, ability } = setup({ recordedName: "web" });

        const result = await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "nginx:1.27" } } }, ability);

        expect(result.name).toBe("web");
      });
    });

    describe("a patch carrying a name beside services that assign no field", () => {
      it("renames without reading a stored definition, so a deployment the console holds no sdl for stays renameable", async () => {
        const { service, ability, deploymentSettingRepository } = setup({ setting: undefined });

        await service.patchByUserIdAndDseq("user-1", "1234", { name: "renamed", services: { web: {} } }, ability);

        expect(deploymentSettingRepository.upsertName).toHaveBeenCalledWith({ userId: "user-1", dseq: "1234", name: "renamed" });
        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).not.toHaveBeenCalled();
      });

      it("counts a service whose every field is an empty record as assigning nothing, broadcasting and pushing nothing", async () => {
        const { service, ability, signerService, providerService } = setup();

        await service.patchByUserIdAndDseq("user-1", "1234", { name: "renamed", services: { web: { expose: {} } } }, ability);

        expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
        expect(providerService.sendManifest).not.toHaveBeenCalled();
      });

      it("still rewrites the definition when a seal arrives beside the empty entries, because the rotation is the patch", async () => {
        const { service, ability, deploymentSettingRepository } = setup();

        await service.patchByUserIdAndDseq("user-1", "1234", { name: "renamed", services: { web: {} }, sealedSecrets: CLIENT_SEAL }, ability);

        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).toHaveBeenCalledWith(expect.objectContaining({ name: "renamed" }));
        expect(deploymentSettingRepository.upsertName).not.toHaveBeenCalled();
      });

      it("refuses a variable named in secretEnv beside the empty entries rather than renaming and dropping it", async () => {
        const { service, ability, deploymentSettingRepository } = setup();

        await expect(
          service.patchByUserIdAndDseq("user-1", "1234", { name: "renamed", services: { web: {} }, secretEnv: ["API_TOKEN"] }, ability)
        ).rejects.toMatchObject({ status: 400 });

        expect(deploymentSettingRepository.upsertName).not.toHaveBeenCalled();
      });

      it("still renames without reading a stored definition when secretEnv names no variable", async () => {
        const { service, ability, deploymentSettingRepository } = setup({ setting: undefined });

        await service.patchByUserIdAndDseq("user-1", "1234", { name: "renamed", secretEnv: [] }, ability);

        expect(deploymentSettingRepository.upsertName).toHaveBeenCalledWith({ userId: "user-1", dseq: "1234", name: "renamed" });
      });

      it("counts an empty array as a value, so clearing a command rewrites the definition rather than renaming", async () => {
        const { service, ability, deploymentSettingRepository } = setup();

        await service.patchByUserIdAndDseq("user-1", "1234", { name: "renamed", services: { web: { command: [] } } }, ability);

        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).toHaveBeenCalledWith(expect.objectContaining({ name: "renamed" }));
        expect(deploymentSettingRepository.upsertName).not.toHaveBeenCalled();
      });
    });

    describe("the activity a patch records", () => {
      const SAVED = {
        userId: "user-1",
        dseq: "1234",
        manifestVersion: Buffer.from(new Uint8Array([1, 2, 3])).toString("base64"),
        changes: { services: [{ service: "web", image: "x", previousImage: "nginx" }] }
      };

      it("records the update as succeeded once the manifest is pushed", async () => {
        const { service, ability, activityService, providerService } = setup();

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

        expect(activityService.record).toHaveBeenCalledTimes(1);
        expect(activityService.record).toHaveBeenCalledWith({ ...updatedActivityOf(SAVED), organizationId: "personal-organization-1" });
        expect(providerService.sendManifest.mock.invocationCallOrder[0]).toBeLessThan(activityService.record.mock.invocationCallOrder[0]);
      });

      it("records a patch a newer one replaced as succeeded, the newer version carrying its edits", async () => {
        const { service, ability, activityService } = setup({ replacedBy: "TkVXRVI=" });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

        expect(activityService.record).toHaveBeenCalledWith({ ...updatedActivityOf(SAVED), organizationId: "personal-organization-1" });
      });

      it("records nothing when a refusal stops the patch before its write", async () => {
        const { service, ability, activityService } = setup();

        await expect(service.patchByUserIdAndDseq("user-1", "1234", { services: { api: { image: "x" } } }, ability)).rejects.toMatchObject({ status: 400 });

        expect(activityService.record).not.toHaveBeenCalled();
        expect(activityService.open).not.toHaveBeenCalled();
      });

      it("records nothing when the definition changed concurrently", async () => {
        const { service, ability, activityService } = setup({ written: undefined });

        await expect(
          service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } }, ifManifestVersion: "STALE" }, ability)
        ).rejects.toMatchObject({
          status: 409
        });

        expect(activityService.record).not.toHaveBeenCalled();
      });

      it("records no update for a rename alone, which applies nothing", async () => {
        const { service, ability, activityService, deploymentOrganizationActivityService } = setup({ storedName: "web-update" });

        await service.patchByUserIdAndDseq("user-1", "1234", { name: "renamed" }, ability);

        expect(activityService.record).not.toHaveBeenCalledWith(expect.objectContaining({ type: "deployment_update" }));
        expect(deploymentOrganizationActivityService.recordUpdated).not.toHaveBeenCalled();
      });

      it("records the variables the patch added, changed and removed by name, never their values", async () => {
        const { service, ability, activityService } = setup();

        await service.patchByUserIdAndDseq(
          "user-1",
          "1234",
          { services: { web: { env: { API_TOKEN: "rotated-token-value", LOG_LEVEL: "debug-level-value", DATABASE_URL: null } } } },
          ability
        );

        const [[recorded]] = activityService.record.mock.calls;
        expect(recorded.meta.changes).toEqual({
          services: [{ service: "web", addedEnv: ["LOG_LEVEL"], changedEnv: ["API_TOKEN"], removedEnv: ["DATABASE_URL"] }]
        });
        expect(JSON.stringify(recorded)).not.toMatch(/rotated-token-value|debug-level-value/);
      });

      it("records a rename made beside the services it changed", async () => {
        const { service, ability, activityService } = setup({ storedName: "web-update" });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } }, name: "renamed" }, ability);

        expect(activityService.record).toHaveBeenCalledWith({
          ...updatedActivityOf({
            ...SAVED,
            changes: { name: { from: "web-update", to: "renamed" }, services: [{ service: "web", image: "x", previousImage: "nginx" }] }
          }),
          organizationId: "personal-organization-1"
        });
      });

      it("records an update that changed nothing it can name without changes, as a rotation of secret values does", async () => {
        const { service, ability, activityService } = setup({ supplied: { s0_e0: "rotated" } });

        await service.patchByUserIdAndDseq("user-1", "1234", { services: { web: {} }, sealedSecrets: CLIENT_SEAL }, ability);

        const [[recorded]] = activityService.record.mock.calls;
        expect(recorded.meta).not.toHaveProperty("changes");
      });

      it("records the update in the organization's feed once saved, even when applying it fails", async () => {
        const { service, ability, signerService, deploymentOrganizationActivityService } = setup({ chainHash: "SOMETHING_ELSE" });
        const failure = createError(400, "Deployment closed");
        signerService.executeDecodedTxByUserWallet.mockRejectedValue(failure);

        await expect(service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability)).rejects.toBe(failure);

        expect(deploymentOrganizationActivityService.recordUpdated).toHaveBeenCalledWith(
          { wallet: expect.objectContaining({ id: 7 }), dseq: "1234" },
          "user-1",
          SAVED.changes
        );
      });

      it("records nothing in the organization's feed when the definition changed concurrently", async () => {
        const { service, ability, deploymentOrganizationActivityService } = setup({ written: undefined });

        await expect(
          service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } }, ifManifestVersion: "STALE" }, ability)
        ).rejects.toMatchObject({ status: 409 });

        expect(deploymentOrganizationActivityService.recordUpdated).not.toHaveBeenCalled();
      });

      it("records an apply that failed with its reason and still answers with the failure", async () => {
        const { service, ability, signerService, activityService } = setup({ chainHash: "SOMETHING_ELSE" });
        const failure = createError(400, "Deployment closed");
        signerService.executeDecodedTxByUserWallet.mockRejectedValue(failure);

        await expect(service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability)).rejects.toBe(failure);

        expect(activityService.record).toHaveBeenCalledTimes(1);
        expect(activityService.record).toHaveBeenCalledWith({ ...failedUpdateActivityOf(SAVED, failure), organizationId: "personal-organization-1" });
      });

      it("opens an update left undecided as pending with a check on it in one transaction, and still answers with the failure", async () => {
        const { service, ability, signerService, activityService, jobQueueService, transactionLog } = setup({ chainHash: "SOMETHING_ELSE" });
        vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00.000Z"), toFake: ["Date"] });
        const undecided = new TxOutcomeUnknownError("ABCDEF");
        signerService.executeDecodedTxByUserWallet.mockRejectedValue(undecided);

        await expect(service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability)).rejects.toBe(undecided);

        const [[opened]] = activityService.open.mock.calls;
        expect(opened).toEqual({ id: expect.any(String), ...failedUpdateActivityOf(SAVED, undecided), organizationId: "personal-organization-1" });
        expect(jobQueueService.enqueue).toHaveBeenCalledWith(
          new ReconcileDeploymentUpdate({ ...SAVED, owner: "akash1owner", activityId: opened.id }),
          reconcileDeploymentUpdateOptionsFor(opened.id, new Date("2026-01-01T00:00:00.000Z"))
        );
        expect(transactionLog).toEqual(["write", "begin", "activity", ReconcileDeploymentUpdate[JOB_NAME], "commit"]);
        expect(activityService.record).not.toHaveBeenCalled();
      });

      it("still answers with the failure of an update left undecided when it cannot be recorded", async () => {
        const { service, ability, signerService, activityService, logger } = setup({ chainHash: "SOMETHING_ELSE" });
        const undecided = new TxOutcomeUnknownError("ABCDEF");
        const recordFailure = new Error("connection reset");
        signerService.executeDecodedTxByUserWallet.mockRejectedValue(undecided);
        activityService.open.mockRejectedValue(recordFailure);

        await expect(service.patchByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability)).rejects.toBe(undecided);

        expect(logger.error).toHaveBeenCalledWith({ event: "UNDECIDED_UPDATE_RECORD_FAILED", userId: "user-1", dseq: "1234", error: recordFailure });
      });
    });

    describe("patchInBackgroundByUserIdAndDseq", () => {
      const SAVED_VERSION = Buffer.from(new Uint8Array([1, 2, 3])).toString("base64");
      const CHANGES = { services: [{ service: "web", image: "x", previousImage: "nginx" }] };

      it("saves the patch together with its pending activity, its apply and a check on it", async () => {
        const { service, ability, transactionLog } = setup();

        await service.patchInBackgroundByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

        expect(transactionLog).toEqual(["begin", "write", "activity", ApplyDeploymentUpdate[JOB_NAME], ReconcileDeploymentUpdate[JOB_NAME], "commit"]);
      });

      it("opens the activity as a pending update of the version it saved", async () => {
        const { service, ability, activityService } = setup();

        const accepted = await service.patchInBackgroundByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

        expect(activityService.open).toHaveBeenCalledWith({
          id: (accepted as { activityId: string }).activityId,
          userId: "user-1",
          organizationId: "personal-organization-1",
          type: "deployment_update",
          status: "pending",
          initiator: "user",
          meta: { dseq: "1234", manifestVersion: SAVED_VERSION, changes: CHANGES },
          dedupeKey: null
        });
      });

      it("queues the apply of the version it saved with the wallet and organization it resolved, on the key of the wallet's deployment, with retries", async () => {
        const { service, ability, jobQueueService } = setup();

        const accepted = await service.patchInBackgroundByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

        expect(jobQueueService.enqueue).toHaveBeenCalledWith(
          new ApplyDeploymentUpdate({
            userId: "user-1",
            dseq: "1234",
            manifestVersion: SAVED_VERSION,
            walletId: 7,
            organizationId: "personal-organization-1",
            activityId: (accepted as { activityId: string }).activityId,
            changes: CHANGES
          }),
          { singletonKey: "applyDeploymentUpdate.7.1234", ...APPLY_DEPLOYMENT_UPDATE_RETRY_OPTIONS }
        );
      });

      describe("a deployment of an organization's wallet", () => {
        const organizationWallet: WalletInitialized = { ...wallet, id: 42, address: "akash1team", userId: null, organizationId: "organization-1" };

        it("saves it under the member who filed it and reports it in the organization's feed of the member who saved it", async () => {
          const { service, ability, walletReaderService, signerService, deploymentSettingRepository, activityService } = setup({
            organizationId: "organization-1"
          });
          walletReaderService.getWalletByUserId.mockResolvedValue(organizationWallet);
          signerService.filedUserIdOf.mockResolvedValue("filer-1");

          const accepted = await service.patchInBackgroundByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

          expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).toHaveBeenCalledWith(
            expect.objectContaining({ userId: "filer-1", dseq: "1234" })
          );
          expect(activityService.open).toHaveBeenCalledWith({
            id: (accepted as { activityId: string }).activityId,
            ...pendingUpdateActivityOf({ userId: "user-1", dseq: "1234", manifestVersion: SAVED_VERSION, changes: CHANGES }),
            organizationId: "organization-1"
          });
        });

        it("queues its apply with the organization's wallet and organization, on that wallet's key", async () => {
          const { service, ability, walletReaderService, signerService, jobQueueService } = setup({ organizationId: "organization-1" });
          walletReaderService.getWalletByUserId.mockResolvedValue(organizationWallet);
          signerService.filedUserIdOf.mockResolvedValue("filer-1");

          const accepted = await service.patchInBackgroundByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

          expect(jobQueueService.enqueue).toHaveBeenCalledWith(
            new ApplyDeploymentUpdate({
              userId: "user-1",
              dseq: "1234",
              manifestVersion: SAVED_VERSION,
              walletId: 42,
              organizationId: "organization-1",
              activityId: (accepted as { activityId: string }).activityId,
              changes: CHANGES
            }),
            { singletonKey: "applyDeploymentUpdate.42.1234", ...APPLY_DEPLOYMENT_UPDATE_RETRY_OPTIONS }
          );
        });

        it("queues its check on the address of the organization's wallet", async () => {
          const { service, ability, walletReaderService, signerService, jobQueueService } = setup({ organizationId: "organization-1" });
          walletReaderService.getWalletByUserId.mockResolvedValue(organizationWallet);
          signerService.filedUserIdOf.mockResolvedValue("filer-1");

          await service.patchInBackgroundByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

          const [reconcileJob] = jobQueueService.enqueue.mock.calls[1];
          expect(reconcileJob).toBeInstanceOf(ReconcileDeploymentUpdate);
          expect(reconcileJob.data).toMatchObject({ userId: "user-1", owner: "akash1team", dseq: "1234" });
        });

        it("saves and queues nothing when the deployment is outside the caller's projects", async () => {
          const { service, ability, walletReaderService, signerService, deploymentSettingRepository, txService, jobQueueService } = setup({
            organizationId: "organization-1"
          });
          walletReaderService.getWalletByUserId.mockResolvedValue(organizationWallet);
          signerService.filedUserIdOf.mockRejectedValue(createError(403, "outside"));

          await expect(service.patchInBackgroundByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability)).rejects.toMatchObject({
            status: 403
          });

          expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).not.toHaveBeenCalled();
          expect(txService.transaction).not.toHaveBeenCalled();
          expect(jobQueueService.enqueue).not.toHaveBeenCalled();
        });
      });

      it("queues a check on the update for the deployment's owner, naming the job that applies it", async () => {
        const { service, ability, jobQueueService } = setup();
        vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00.000Z"), toFake: ["Date"] });

        const accepted = await service.patchInBackgroundByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

        const { activityId } = accepted as { activityId: string };
        expect(jobQueueService.enqueue).toHaveBeenCalledWith(
          new ReconcileDeploymentUpdate({
            userId: "user-1",
            owner: "akash1owner",
            dseq: "1234",
            manifestVersion: SAVED_VERSION,
            activityId,
            updateJobId: "apply-job-1",
            changes: CHANGES
          }),
          reconcileDeploymentUpdateOptionsFor(activityId, new Date("2026-01-01T00:00:00.000Z"))
        );
      });

      it("records the update in the organization's feed once the save commits", async () => {
        const { service, ability, deploymentOrganizationActivityService, transactionLog } = setup();
        deploymentOrganizationActivityService.recordUpdated.mockImplementation(async () => {
          transactionLog.push("team activity");
        });

        await service.patchInBackgroundByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

        expect(deploymentOrganizationActivityService.recordUpdated).toHaveBeenCalledWith(
          { wallet: expect.objectContaining({ id: 7 }), dseq: "1234" },
          "user-1",
          CHANGES
        );
        expect(transactionLog.slice(-2)).toEqual(["commit", "team activity"]);
      });

      it("answers with the activity to follow and the version to guard the next patch on", async () => {
        const { service, ability, activityService } = setup();

        const accepted = await service.patchInBackgroundByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

        expect(accepted).toEqual({ activityId: activityService.open.mock.calls[0][0].id, manifestVersion: SAVED_VERSION });
      });

      it("applies nothing and records no outcome during the request", async () => {
        const { service, ability, signerService, providerService, activityService, deploymentReaderService, probeJobService } = setup({
          chainHash: "SOMETHING_ELSE",
          isTrialing: true
        });

        await service.patchInBackgroundByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability);

        expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
        expect(providerService.sendManifest).not.toHaveBeenCalled();
        expect(probeJobService.restartForUpdatedDeployment).not.toHaveBeenCalled();
        expect(deploymentReaderService.findByWalletAndDseq).not.toHaveBeenCalled();
        expect(activityService.record).not.toHaveBeenCalled();
      });

      it("answers 409 and commits nothing when the definition changed concurrently", async () => {
        const { service, ability, activityService, jobQueueService, transactionLog } = setup({ written: undefined });

        await expect(
          service.patchInBackgroundByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } }, ifManifestVersion: "STALE" }, ability)
        ).rejects.toMatchObject({ status: 409, errorCode: "deployment_definition_changed" });

        expect(transactionLog).toEqual(["begin", "write"]);
        expect(activityService.open).not.toHaveBeenCalled();
        expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      });

      it("opens no transaction when a refusal stops the patch before its write", async () => {
        const { service, ability, txService, deploymentSettingRepository } = setup();

        await expect(service.patchInBackgroundByUserIdAndDseq("user-1", "1234", { services: { api: { image: "x" } } }, ability)).rejects.toMatchObject({
          status: 400
        });

        expect(txService.transaction).not.toHaveBeenCalled();
        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).not.toHaveBeenCalled();
      });

      it("renames during the request and queues nothing for a name alone", async () => {
        const { service, ability, deploymentSettingRepository, txService, jobQueueService } = setup();

        const renamed = await service.patchInBackgroundByUserIdAndDseq("user-1", "1234", { name: "renamed" }, ability);

        expect(renamed).toMatchObject({ name: "renamed" });
        expect(renamed).not.toHaveProperty("activityId");
        expect(deploymentSettingRepository.upsertName).toHaveBeenCalledWith({ userId: "user-1", dseq: "1234", name: "renamed" });
        expect(txService.transaction).not.toHaveBeenCalled();
        expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      });

      it("refuses to commit a patch the queue accepted no apply for, queueing no check either", async () => {
        const { service, ability, jobQueueService, transactionLog } = setup();
        jobQueueService.enqueue.mockResolvedValueOnce(null);

        await expect(service.patchInBackgroundByUserIdAndDseq("user-1", "1234", { services: { web: { image: "x" } } }, ability)).rejects.toThrow(
          "Refusing to save a patch of deployment 1234 without the job that applies it: the queue accepted no job"
        );

        expect(jobQueueService.enqueue).toHaveBeenCalledTimes(1);
        expect(transactionLog).not.toContain("commit");
      });
    });

    describe("replaceDefinitionByUserIdAndDseq", () => {
      const REPLACED_VERSION = Buffer.from(new Uint8Array([1, 2, 3])).toString("base64");

      function storedSdlWithImage(image: string, sdl = STORED_SDL) {
        return sdl.replace("image: nginx", `image: ${image}`);
      }

      it("records the submitted sdl, keeping every held value a reference still names", async () => {
        const { service, ability, deploymentSettingRepository, sealedFor } = setup({ held: { s0_e0: "token", s0_e1: "postgres://db" } });

        await service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: storedSdlWithImage("nginx:1.27") }, ability);

        const [{ sdl }] = vi.mocked(deploymentSettingRepository.replaceDefinitionIfVersionMatches).mock.calls[0];
        expect(sdl).toContain("image: nginx:1.27");
        expect(sealedFor()).toEqual({ s0_e0: "token", s0_e1: "postgres://db" });
      });

      it("drops a held value no reference names any longer", async () => {
        const { service, ability, sealedFor } = setup({ held: { s0_e0: "token", s0_e1: "postgres://db" } });

        await service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: STORED_SDL.replace("      - DATABASE_URL=ac-secret://s0_e1\n", "") }, ability);

        expect(sealedFor()).toEqual({ s0_e0: "token" });
      });

      it("answers a reference from the held values, opened under the row's organization", async () => {
        const { service, ability, sdlSecretsService } = setup({ held: { s0_e0: "token" }, organizationId: "organization-of-the-row" });

        await service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: STORED_SDL, sealedSecrets: CLIENT_SEAL }, ability);

        expect(sdlSecretsService.receiveReplacement).toHaveBeenCalledWith(
          { userId: "user-1", organizationId: "organization-of-the-row", dseq: "1234", sealedSecrets: STORED_TOKEN },
          { sdl: yaml.raw<SDLInput>(STORED_SDL), rawSdl: STORED_SDL, sealedSecrets: CLIENT_SEAL }
        );
        expect(sdlSecretsService.receive).not.toHaveBeenCalled();
      });

      it("opens nothing for a deployment that stores no token", async () => {
        const { service, ability, sdlSecretsService } = setup({ storedToken: null });

        await service.replaceDefinitionByUserIdAndDseq(
          "user-1",
          "1234",
          { sdl: STORED_SDL_WITH_PLAINTEXT.replace("API_TOKEN=ac-secret://s0_e0", "API_TOKEN=x"), secretEnv: [] },
          ability
        );

        expect(sdlSecretsService.receiveReplacement).not.toHaveBeenCalled();
        expect(sdlSecretsService.receive).toHaveBeenCalledWith(expect.objectContaining({ inherited: {} }));
      });

      it("stores only the supplied values once the opening sets the stored token aside", async () => {
        const { service, ability, sealedFor } = setup({ held: {}, received: { s0_e0: "fresh-token", s0_e1: "postgres://fresh" } });

        await service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: STORED_SDL, sealedSecrets: CLIENT_SEAL }, ability);

        expect(sealedFor()).toEqual({ s0_e0: "fresh-token", s0_e1: "postgres://fresh" });
      });

      it("answers what the opening refuses, recording nothing", async () => {
        const refusal = createError(409, "sealed for another member", { errorCode: "stored_secrets_unavailable" });
        const { service, ability, deploymentSettingRepository } = setup({ openStoredError: refusal });

        await expect(service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: STORED_SDL }, ability)).rejects.toBe(refusal);
        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).not.toHaveBeenCalled();
      });

      it("prefers a supplied value over the held one", async () => {
        const { service, ability, sealedFor } = setup({ held: { s0_e0: "token", s0_e1: "postgres://db" }, received: { s0_e0: "rotated" } });

        await service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: STORED_SDL, sealedSecrets: CLIENT_SEAL }, ability);

        expect(sealedFor()).toEqual({ s0_e0: "rotated", s0_e1: "postgres://db" });
      });

      it("refuses what the secrets intake refuses, recording nothing", async () => {
        const { service, ability, deploymentSettingRepository } = setup({
          receiveErrors: [{ schemaPath: "", instancePath: "/services/web/env/1", keyword: "sdl-reference", params: {}, message: "no value supplied" }]
        });

        await expect(service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: STORED_SDL }, ability)).rejects.toMatchObject({
          status: 400,
          message: "Invalid SDL: no value supplied"
        });
        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).not.toHaveBeenCalled();
      });

      it("answers 404 naming the definition route for a deployment the console recorded no sdl for", async () => {
        const { service, ability } = setup({ setting: undefined });

        await expect(service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: STORED_SDL }, ability)).rejects.toMatchObject({
          status: 404,
          message: expect.stringContaining("POST /v1/deployments/{dseq}/definition")
        });
      });

      it("refuses an sdl that is not yaml before opening anything", async () => {
        const { service, ability, sdlSecretsService } = setup();

        await expect(service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: "services: [" }, ability)).rejects.toMatchObject({ status: 400 });
        expect(sdlSecretsService.receiveReplacement).not.toHaveBeenCalled();
      });

      it("refuses a resource change before recording anything", async () => {
        const { service, ability, deploymentSettingRepository } = setup({
          onChainGroupSpecs: [{ ...createDeploymentInfoGroupSeed({ name: "patched-group" }).group_spec, resources: [] }]
        });

        await expect(service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: STORED_SDL }, ability)).rejects.toMatchObject({ status: 422 });
        expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).not.toHaveBeenCalled();
      });

      describe("plain values", () => {
        it("keeps one the deployment stores in the clear readable when it comes back unchanged", async () => {
          const { service, ability, deploymentSettingRepository, sealedFor } = setup({ sdl: STORED_SDL_WITH_PLAINTEXT, held: { s0_e0: "token" } });

          await service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: storedSdlWithImage("nginx:1.27", STORED_SDL_WITH_PLAINTEXT) }, ability);

          const [{ sdl }] = vi.mocked(deploymentSettingRepository.replaceDefinitionIfVersionMatches).mock.calls[0];
          expect(sdl).toContain("LOG_LEVEL=debug");
          expect(sealedFor()).toEqual({ s0_e0: "token" });
        });

        it("keeps one readable when it only moves within its service's list", async () => {
          const stored = STORED_SDL_WITH_PLAINTEXT.replace("      - LOG_LEVEL=debug", "      - LOG_LEVEL=debug\n      - MODE=production");
          const reordered = STORED_SDL_WITH_PLAINTEXT.replace("      - LOG_LEVEL=debug", "      - MODE=production\n      - LOG_LEVEL=debug");
          const { service, ability, deploymentSettingRepository } = setup({ sdl: stored, held: { s0_e0: "token" } });

          await service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: reordered }, ability);

          const [{ sdl }] = vi.mocked(deploymentSettingRepository.replaceDefinitionIfVersionMatches).mock.calls[0];
          expect(sdl).toContain("LOG_LEVEL=debug");
          expect(sdl).toContain("MODE=production");
        });

        it("seals one whose value changed when the request says nothing about which values are secret", async () => {
          const { service, ability, deploymentSettingRepository, sealedFor } = setup({ sdl: STORED_SDL_WITH_PLAINTEXT, held: { s0_e0: "token" } });

          await service.replaceDefinitionByUserIdAndDseq(
            "user-1",
            "1234",
            { sdl: STORED_SDL_WITH_PLAINTEXT.replace("LOG_LEVEL=debug", "LOG_LEVEL=trace") },
            ability
          );

          const [{ sdl }] = vi.mocked(deploymentSettingRepository.replaceDefinitionIfVersionMatches).mock.calls[0];
          expect(sdl).toContain("LOG_LEVEL=ac-secret://s1_e0");
          expect(sealedFor()).toEqual({ s0_e0: "token", s1_e0: "trace" });
        });

        it("seals one a service it did not hold before sets", async () => {
          const renamed = STORED_SDL_WITH_PLAINTEXT.replaceAll("worker", "jobs");
          const { service, ability, deploymentSettingRepository } = setup({ sdl: STORED_SDL_WITH_PLAINTEXT, held: { s0_e0: "token" } });

          await service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: renamed }, ability);

          const [{ sdl }] = vi.mocked(deploymentSettingRepository.replaceDefinitionIfVersionMatches).mock.calls[0];
          expect(sdl).not.toContain("LOG_LEVEL=debug");
        });

        it("keeps a changed one readable when secretEnv is empty", async () => {
          const { service, ability, deploymentSettingRepository } = setup({ sdl: STORED_SDL_WITH_PLAINTEXT, held: { s0_e0: "token" } });

          await service.replaceDefinitionByUserIdAndDseq(
            "user-1",
            "1234",
            { sdl: STORED_SDL_WITH_PLAINTEXT.replace("LOG_LEVEL=debug", "LOG_LEVEL=trace"), secretEnv: [] },
            ability
          );

          const [{ sdl }] = vi.mocked(deploymentSettingRepository.replaceDefinitionIfVersionMatches).mock.calls[0];
          expect(sdl).toContain("LOG_LEVEL=trace");
        });

        it("seals an unchanged one once secretEnv names it", async () => {
          const { service, ability, deploymentSettingRepository, sealedFor } = setup({ sdl: STORED_SDL_WITH_PLAINTEXT, held: { s0_e0: "token" } });

          await service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: STORED_SDL_WITH_PLAINTEXT, secretEnv: ["LOG_LEVEL"] }, ability);

          const [{ sdl }] = vi.mocked(deploymentSettingRepository.replaceDefinitionIfVersionMatches).mock.calls[0];
          expect(sdl).not.toContain("LOG_LEVEL=debug");
          expect(sealedFor()).toEqual({ s0_e0: "token", s1_e0: "debug" });
        });

        it("refuses a secretEnv name no service sets", async () => {
          const { service, ability } = setup({ sdl: STORED_SDL_WITH_PLAINTEXT, held: { s0_e0: "token" } });

          await expect(
            service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: STORED_SDL_WITH_PLAINTEXT, secretEnv: ["MISSPELT"] }, ability)
          ).rejects.toMatchObject({ status: 400, message: expect.stringContaining("MISSPELT") });
        });

        it("keeps a changed one readable beside a seal", async () => {
          const { service, ability, deploymentSettingRepository } = setup({ sdl: STORED_SDL_WITH_PLAINTEXT, held: { s0_e0: "token" } });

          await service.replaceDefinitionByUserIdAndDseq(
            "user-1",
            "1234",
            { sdl: STORED_SDL_WITH_PLAINTEXT.replace("LOG_LEVEL=debug", "LOG_LEVEL=trace"), sealedSecrets: CLIENT_SEAL },
            ability
          );

          const [{ sdl }] = vi.mocked(deploymentSettingRepository.replaceDefinitionIfVersionMatches).mock.calls[0];
          expect(sdl).toContain("LOG_LEVEL=trace");
        });
      });

      describe("what it writes", () => {
        it("guards the write on the version it read when the request names none", async () => {
          const { service, ability, deploymentSettingRepository } = setup();

          await service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: STORED_SDL }, ability);

          expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).toHaveBeenCalledWith(
            expect.objectContaining({ expectedManifestVersion: STORED_VERSION, manifestVersion: REPLACED_VERSION, sealedSecrets: "resealed.token.aaa.bbb.ccc" })
          );
        });

        it("guards the write on the version the request names", async () => {
          const { service, ability, deploymentSettingRepository } = setup();

          await service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: STORED_SDL, ifManifestVersion: "RVhQRUNURUQ=" }, ability);

          expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).toHaveBeenCalledWith(
            expect.objectContaining({ expectedManifestVersion: "RVhQRUNURUQ=" })
          );
        });

        it("answers 409 with a code when the row moved on", async () => {
          const { service, ability } = setup({ written: undefined });

          await expect(service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: STORED_SDL }, ability)).rejects.toMatchObject({
            status: 409,
            errorCode: "deployment_definition_changed"
          });
        });

        it("renames the deployment it replaces", async () => {
          const { service, ability, deploymentSettingRepository } = setup();

          const result = await service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: STORED_SDL, name: "renamed" }, ability);

          expect(deploymentSettingRepository.replaceDefinitionIfVersionMatches).toHaveBeenCalledWith(expect.objectContaining({ name: "renamed" }));
          expect(result.name).toBe("renamed");
        });

        it("resolves the stored form of the document with the merged values, under the wallet's trial limits", async () => {
          const { service, ability, sdlService } = setup({ held: { s0_e0: "token", s0_e1: "postgres://db" }, isTrialing: true });

          await service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: STORED_SDL }, ability);

          expect(sdlService.generateResolvedManifest).toHaveBeenCalledWith({
            sdl: expect.stringContaining("API_TOKEN=ac-secret://s0_e0"),
            secrets: { s0_e0: "token", s0_e1: "postgres://db" },
            isTrialing: true
          });
        });

        it("bounds the whole set it would store", async () => {
          const { service, ability } = setup({ held: { s0_e0: "token", s0_e1: "postgres://db" }, maxCount: 1 });

          await expect(service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: STORED_SDL }, ability)).rejects.toMatchObject({ status: 400 });
        });

        it("logs what it replaced without any value", async () => {
          const { service, ability, logger } = setup({ held: { s0_e0: "token", s0_e1: "postgres://db" }, received: { s0_e0: "rotated" } });

          await service.replaceDefinitionByUserIdAndDseq(
            "user-1",
            "1234",
            { sdl: STORED_SDL, sealedSecrets: CLIENT_SEAL, ifManifestVersion: STORED_VERSION },
            ability
          );

          expect(logger.info).toHaveBeenCalledWith({
            event: "DEPLOYMENT_DEFINITION_REPLACED",
            userId: "user-1",
            dseq: "1234",
            serviceCount: 1,
            keptSecretCount: 1,
            secretCount: 2,
            guarded: true
          });
        });

        it("updates the deployment, pushes the manifest and answers with the version it recorded", async () => {
          const { service, ability, signerService, providerService } = setup();

          const result = await service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: STORED_SDL }, ability);

          expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledTimes(1);
          expect(providerService.sendManifest).toHaveBeenCalledTimes(1);
          expect(result.manifestVersion).toBe(REPLACED_VERSION);
        });

        it("records the services it changed, removed and added", async () => {
          const replaced = STORED_SDL_WITH_PLAINTEXT.replace("image: nginx", "image: nginx:1.27").replaceAll("worker", "jobs");
          const { service, ability, activityService } = setup({ sdl: STORED_SDL_WITH_PLAINTEXT, held: { s0_e0: "token" } });

          await service.replaceDefinitionByUserIdAndDseq("user-1", "1234", { sdl: replaced, secretEnv: [] }, ability);

          const [[recorded]] = activityService.record.mock.calls;
          expect(recorded.meta).toMatchObject({
            changes: {
              services: [
                { service: "web", image: "nginx:1.27" },
                { service: "worker", removedEnv: ["LOG_LEVEL"] },
                { service: "jobs", image: "busybox", addedEnv: ["LOG_LEVEL"] }
              ]
            }
          });
        });
      });

      describe("replaceDefinitionInBackgroundByUserIdAndDseq", () => {
        it("saves the definition with its pending activity, its apply and a check on it, and answers with both", async () => {
          const { service, ability, transactionLog, signerService } = setup();

          const accepted = await service.replaceDefinitionInBackgroundByUserIdAndDseq("user-1", "1234", { sdl: storedSdlWithImage("nginx:1.27") }, ability);

          expect(transactionLog).toEqual(["begin", "write", "activity", ApplyDeploymentUpdate[JOB_NAME], ReconcileDeploymentUpdate[JOB_NAME], "commit"]);
          expect(accepted).toEqual({ activityId: expect.any(String), manifestVersion: REPLACED_VERSION });
          expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
        });
      });
    });

    function setup(input?: {
      sdl?: string;
      setting?: DeploymentSettingsOutput | undefined;
      storedVersion?: string | null;
      storedToken?: string | null;
      held?: Record<string, string>;
      supplied?: Record<string, string>;
      resolveErrors?: Array<{ schemaPath: string; instancePath: string; keyword: string; params: Record<string, unknown>; message: string }>;
      maxCount?: number;
      written?: string | undefined;
      recordedName?: string;
      chainHash?: string;
      providers?: string[];
      openStoredError?: Error;
      isTrialing?: boolean;
      onChainGroupSpecs?: OnChainGroupSpec[];
      replacedBy?: string;
      received?: Record<string, string>;
      receiveErrors?: ValidationError[];
      organizationId?: string;
      storedName?: string | null;
    }) {
      const manifestVersion = new Uint8Array([1, 2, 3]);
      const storedName = input?.storedName ?? null;
      const storedToken = input?.storedToken === undefined ? STORED_TOKEN : input.storedToken;
      const hasSetting = !("setting" in (input ?? {})) || input?.setting !== undefined;

      const walletReaderService = mock<WalletReaderService>();
      walletReaderService.getWalletByUserId.mockResolvedValue(
        mock<WalletInitialized>({
          id: 7,
          userId: "user-1",
          organizationId: "personal-organization-1",
          address: "akash1owner",
          isTrialing: input?.isTrialing ?? false
        })
      );

      const deploymentSettingRepository = mock<DeploymentSettingRepository>();
      const scoped = mock<DeploymentSettingRepository>();
      const storedVersion = input?.storedVersion === undefined ? STORED_VERSION : input.storedVersion;
      const organizationId = input?.organizationId ?? "personal-organization-1";
      scoped.findOneBy.mockResolvedValue(
        hasSetting
          ? mock<DeploymentSettingsOutput>({
              sdl: input?.sdl ?? STORED_SDL,
              name: storedName,
              sealedSecrets: storedToken,
              manifestVersion: storedVersion,
              organizationId
            })
          : undefined
      );
      const transactionLog: string[] = [];
      scoped.replaceDefinitionIfVersionMatches.mockImplementation(async ({ name, sdl, sealedSecrets, manifestVersion }) => {
        transactionLog.push("write");
        const id = "written" in (input ?? {}) ? input!.written : randomUUID();
        if (id === undefined) return undefined;

        scoped.findOneBy.mockResolvedValue(
          mock<DeploymentSettingsOutput>({
            sdl,
            name: name ?? storedName,
            sealedSecrets,
            manifestVersion: input?.replacedBy ?? manifestVersion,
            organizationId
          })
        );
        return { id, name: name ?? input?.recordedName ?? null };
      });
      scoped.upsertName.mockImplementation(async ({ name }) => name);
      deploymentSettingRepository.accessibleBy.mockReturnValue(scoped);

      const deploymentReaderService = mock<DeploymentReaderService>();
      const chainDeployment: Awaited<ReturnType<DeploymentReaderService["findByWalletAndDseq"]>> = {
        deployment: { id: { owner: "akash1owner", dseq: "1234" }, state: "active", hash: input?.chainHash ?? "OTHER", created_at: "" },
        leases: (input?.providers ?? ["akash1provider"]).map(provider =>
          mock<Awaited<ReturnType<DeploymentReaderService["findByWalletAndDseq"]>>["leases"][number]>({ id: { provider } })
        ),
        escrow_account: mock()
      };
      deploymentReaderService.findByWalletAndDseq.mockResolvedValue(chainDeployment);
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockResolvedValue(chainDeployment);
      deploymentReaderService.findWithGroupSpecsByWalletAndDseq.mockResolvedValue({ deployment: chainDeployment, groupSpecs: input?.onChainGroupSpecs ?? [] });

      const resolved: GenerateResolvedManifestResult = input?.resolveErrors
        ? { ok: false, value: input.resolveErrors }
        : {
            ok: true,
            value: {
              manifestVersion,
              manifest: mock<SdlManifest>({ groups: [{ name: "patched-group", services: [{ name: "web", expose: [{ global: true }] }] }], groupSpecs: [] })
            }
          };
      const sdlService = mock<SdlService>();
      sdlService.generateResolvedManifest.mockResolvedValue(resolved);
      sdlService.parse.mockImplementation(raw => ({ ok: true, value: yaml.raw<SDLInput>(raw) }));

      const sdlSecretsService = mock<SdlSecretsService>();
      if (input?.openStoredError) sdlSecretsService.openStored.mockRejectedValue(input.openStoredError);
      else sdlSecretsService.openStored.mockResolvedValue(input?.held ?? {});
      const received: ReceiveSdlSecretsResult = input?.receiveErrors ? { ok: false, value: input.receiveErrors } : { ok: true, value: input?.received ?? {} };
      if (input?.openStoredError) sdlSecretsService.receiveReplacement.mockRejectedValue(input.openStoredError);
      else sdlSecretsService.receiveReplacement.mockResolvedValue({ held: input?.held ?? {}, received });
      sdlSecretsService.receiveForMerge.mockResolvedValue(input?.supplied ?? {});
      sdlSecretsService.receive.mockResolvedValue(received);
      sdlSecretsService.sealForStorage.mockResolvedValue("resealed.token.aaa.bbb.ccc");
      const maxCount = input?.maxCount;
      sdlSecretsService.assertStorable.mockImplementation(secrets => {
        if (maxCount !== undefined && Object.keys(secrets).length > maxCount) {
          throw createError(400, `At most ${maxCount} secrets may be stored for one deployment`);
        }
      });

      const providerService = mock<ProviderService>();
      const signerService = mock<ManagedSignerService>();
      signerService.filedUserIdOf.mockImplementation(async (_wallet, actingUserId) => actingUserId);
      const logger = mock<ReturnType<CreateLogger>>();
      const createLogger: CreateLogger = () => logger;

      const sdlReferenceService = new SdlReferenceService();
      const probeJobService = mock<TrialWorkloadProbeJobService>();
      const leaseGpuDetectionJobService = mock<LeaseGpuDetectionJobService>();
      const ability = mock<AnyAbility>();
      const txService = mock<TxService>();
      txService.transaction.mockImplementation(async cb => {
        transactionLog.push("begin");
        const result = await cb();
        transactionLog.push("commit");
        return result;
      });
      const jobQueueService = mock<JobQueueService>();
      jobQueueService.enqueue.mockImplementation(async job => {
        transactionLog.push(job.name);
        return job instanceof ApplyDeploymentUpdate ? "apply-job-1" : "reconcile-job-1";
      });
      const activityService = mock<ActivityService>();
      activityService.open.mockImplementation(async () => {
        transactionLog.push("activity");
      });
      const deploymentOrganizationActivityService = mock<DeploymentOrganizationActivityService>();
      const service = new DeploymentWriterService(
        signerService,
        mock<RpcMessageService>(),
        sdlService,
        mockConfigService<BillingConfigService>({}),
        providerService,
        deploymentReaderService,
        walletReaderService,
        mock<StaleManagedDeploymentsCleanerService>(),
        createLogger,
        mockConfigService<DeploymentConfigService>({}),
        deploymentSettingRepository,
        txService,
        jobQueueService,
        sdlSecretsService,
        new SdlSecretsDerivationService(new SdlReferenceService()),
        new SdlPatchService(),
        sdlReferenceService,
        mock<SdlSecretsInheritanceService>(),
        probeJobService,
        leaseGpuDetectionJobService,
        activityService,
        mock<DeploymentProjectService>(),
        deploymentOrganizationActivityService,
        mock<DeploymentDepositLedgerService>(),
        mock<DeploymentHttpService>(),
        mock<ChainErrorService>(),
        mock<DeploymentPresenceService>(),
        mock<UserGpuBidCheckService>(),
        mock<UserRepository>(),
        mock<FeatureFlagsService>(),
        mock<MarketplaceTemplateService>(),
        mock<TemplateUsageService>()
      );

      function sealedFor() {
        return vi.mocked(sdlSecretsService.sealForStorage).mock.calls[0][0].secrets;
      }

      return {
        service,
        ability,
        deploymentSettingRepository: scoped,
        unscopedDeploymentSettingRepository: deploymentSettingRepository,
        walletReaderService,
        deploymentReaderService,
        sdlService,
        sdlSecretsService,
        providerService,
        signerService,
        logger,
        sdlReferenceService,
        probeJobService,
        leaseGpuDetectionJobService,
        txService,
        jobQueueService,
        activityService,
        deploymentOrganizationActivityService,
        transactionLog,
        sealedFor
      };
    }
  });

  describe("applySavedPatch", () => {
    const savedPatch = { userId: "user-1", dseq: "100", manifestVersion: savedVersion };

    it("does nothing once a newer patch replaced the version it was given", async () => {
      const { service, ability, deploymentReaderService, sdlSecretsService, signerService, providerService, probeJobService, leaseGpuDetectionJobService } =
        setup({
          isTrialing: true,
          storedManifestVersion: "TkVXRVI="
        });

      await service.applySavedPatch(savedPatch, ability);

      expect(deploymentReaderService.findByWalletAndDseqWithoutProviderStatus).not.toHaveBeenCalled();
      expect(sdlSecretsService.openStored).not.toHaveBeenCalled();
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(providerService.sendManifest).not.toHaveBeenCalled();
      expect(probeJobService.restartForUpdatedDeployment).not.toHaveBeenCalled();
      expect(leaseGpuDetectionJobService.restartForUpdatedDeployment).not.toHaveBeenCalled();
    });

    it("logs the patch it found replaced, naming the deployment", async () => {
      const { service, ability, logger } = setup({ storedManifestVersion: "TkVXRVI=" });

      await service.applySavedPatch(savedPatch, ability);

      expect(logger.info).toHaveBeenCalledWith({ event: "DEPLOYMENT_PATCH_REPLACED", userId: "user-1", dseq: "100" });
    });

    it("reads the saved row through the ability it is given, looking it up by the deployment alone", async () => {
      const { service, ability, deploymentSettingRepository, scopedSettingRepository } = setup();

      await service.applySavedPatch(savedPatch, ability);

      expect(deploymentSettingRepository.accessibleBy).toHaveBeenCalledWith(ability, "read");
      expect(scopedSettingRepository.findOneBy).toHaveBeenCalledWith({ userId: "user-1", dseq: "100" });
    });

    it("answers 404 and applies nothing when the deployment's row holds no definition", async () => {
      const { service, ability, signerService, providerService } = setup({ sourceSetting: undefined });

      await expect(service.applySavedPatch(savedPatch, ability)).rejects.toMatchObject({ status: 404 });
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(providerService.sendManifest).not.toHaveBeenCalled();
    });

    it("opens the saved token under the user and the deployment it was sealed for", async () => {
      const { service, ability, sdlSecretsService } = setup();

      await service.applySavedPatch(savedPatch, ability);

      expect(sdlSecretsService.openStored).toHaveBeenCalledWith({
        userId: "user-1",
        organizationId: "organization-of-the-row",
        dseq: "100",
        sealedSecrets: "stored.token.aaa.bbb.ccc"
      });
    });

    it("rebuilds the manifest from the saved sdl and the values its token holds", async () => {
      const held = { API_TOKEN: ENV_VALUE, DATABASE_URL: "postgres://db" };
      const { service, ability, sdlService } = setup({ held });

      await service.applySavedPatch(savedPatch, ability);

      expect(sdlService.generateResolvedManifest).toHaveBeenCalledWith(expect.objectContaining({ sdl: SDL_OF_A_REDEPLOY, secrets: held }));
    });

    it("holds a trialing wallet to no trial limit, the save having applied them", async () => {
      const { service, ability, sdlService } = setup({ isTrialing: true });

      await service.applySavedPatch(savedPatch, ability);

      expect(sdlService.generateResolvedManifest).toHaveBeenCalledWith(expect.not.objectContaining({ isTrialing: true }));
    });

    it("reaches no key service when the saved definition holds no token", async () => {
      const { service, ability, sdlSecretsService, sdlService } = setup({
        sourceSetting: mock<DeploymentSettingsOutput>({ sdl: SDL_OF_A_REDEPLOY, sealedSecrets: null, manifestVersion: savedVersion })
      });

      await service.applySavedPatch(savedPatch, ability);

      expect(sdlSecretsService.openStored).not.toHaveBeenCalled();
      expect(sdlService.generateResolvedManifest).toHaveBeenCalledWith(expect.objectContaining({ secrets: {} }));
    });

    it("reads the chain without asking any provider for a lease status", async () => {
      const { service, ability, deploymentReaderService } = setup();

      await service.applySavedPatch(savedPatch, ability);

      expect(deploymentReaderService.findByWalletAndDseqWithoutProviderStatus).toHaveBeenCalledWith(wallet, "100");
      expect(deploymentReaderService.findByWalletAndDseq).not.toHaveBeenCalled();
    });

    it("updates the chain to the version it rebuilt when the chain holds another", async () => {
      const { service, ability, signerService, rpcMessageService } = setup({ onChainHash: "c3RhbGU=" });
      const updateMsg = { typeUrl: "/update", value: MsgUpdateDeployment.fromPartial({}) };
      rpcMessageService.getUpdateDeploymentMsg.mockReturnValue(updateMsg);

      await service.applySavedPatch(savedPatch, ability);

      expect(rpcMessageService.getUpdateDeploymentMsg).toHaveBeenCalledWith({ owner: wallet.address, dseq: "100", hash: new Uint8Array([4, 5, 6]) });
      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledWith(wallet, [updateMsg], { actingUserId: "user-1" });
    });

    it("leaves the chain alone when it already holds the saved version, still pushing the manifest", async () => {
      const { service, ability, signerService, providerService } = setup({ onChainHash: savedVersion });

      await service.applySavedPatch(savedPatch, ability);

      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(providerService.sendManifest).toHaveBeenCalledTimes(1);
    });

    it("checks that the member may still sign right before it signs the update of the chain", async () => {
      const { service, ability, signerService } = setup({ onChainHash: "c3RhbGU=" });
      const assertMayStillSign = vi.fn().mockResolvedValue(undefined);

      await service.applySavedPatch(savedPatch, ability, { assertMayStillSign });

      expect(assertMayStillSign).toHaveBeenCalledTimes(1);
      expect(assertMayStillSign.mock.invocationCallOrder[0]).toBeLessThan(signerService.executeDecodedTxByUserWallet.mock.invocationCallOrder[0]);
    });

    it("signs nothing and pushes nothing when the member may no longer sign", async () => {
      const { service, ability, signerService, providerService } = setup({ onChainHash: "c3RhbGU=" });
      const refusal = new Error("access revoked");

      await expect(service.applySavedPatch(savedPatch, ability, { assertMayStillSign: vi.fn().mockRejectedValue(refusal) })).rejects.toBe(refusal);

      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(providerService.sendManifest).not.toHaveBeenCalled();
    });

    it("pushes the manifest of an update an earlier attempt landed without checking whether the member may still sign", async () => {
      const { service, ability, providerService } = setup({ onChainHash: savedVersion });
      const assertMayStillSign = vi.fn().mockRejectedValue(new Error("access revoked"));

      await service.applySavedPatch(savedPatch, ability, { assertMayStillSign });

      expect(assertMayStillSign).not.toHaveBeenCalled();
      expect(providerService.sendManifest).toHaveBeenCalledTimes(1);
    });

    it("pushes the rebuilt manifest once to each provider holding a lease, with that provider's credentials", async () => {
      const { service, ability, providerService, deploymentReaderService } = setup();
      const [lease] = deploymentData.leases;
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockResolvedValue({
        ...deploymentData,
        leases: ["provider-1", "provider-2", "provider-1"].map(provider => ({ ...lease, id: { ...lease.id, provider } }))
      });
      providerService.toProviderAuth.mockImplementation(async ({ provider }) => ({ type: "jwt", token: `token-for-${provider}` }));

      await service.applySavedPatch(savedPatch, ability);

      expect(providerService.toProviderAuth).toHaveBeenCalledWith({ walletId: wallet.id, provider: "provider-1" });
      expect(providerService.sendManifest.mock.calls.map(([push]) => push)).toEqual([
        { provider: "provider-1", dseq: "100", manifest: expect.stringContaining("resolved-group"), auth: { type: "jwt", token: "token-for-provider-1" } },
        { provider: "provider-2", dseq: "100", manifest: expect.stringContaining("resolved-group"), auth: { type: "jwt", token: "token-for-provider-2" } }
      ]);
    });

    it("pushes the manifest again without a second chain update when retried after its update landed", async () => {
      const { service, ability, signerService, providerService, deploymentReaderService } = setup();
      providerService.sendManifest.mockRejectedValueOnce(new Error("provider unreachable"));
      await expect(service.applySavedPatch(savedPatch, ability)).rejects.toThrow("provider unreachable");
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockResolvedValue({
        ...deploymentData,
        deployment: { ...deploymentData.deployment, hash: savedVersion }
      });

      await service.applySavedPatch(savedPatch, ability);

      expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledTimes(1);
      expect(providerService.sendManifest).toHaveBeenCalledTimes(2);
    });

    it("starts a trialing wallet's probes and its gpu read over once the manifest is pushed", async () => {
      const { service, ability, providerService, probeJobService, leaseGpuDetectionJobService } = setup({ isTrialing: true });

      await service.applySavedPatch(savedPatch, ability);

      const pushed = providerService.sendManifest.mock.invocationCallOrder[0];
      expect(probeJobService.restartForUpdatedDeployment).toHaveBeenCalledWith({ walletId: wallet.id, dseq: "100", updatedAt: expect.any(Date) });
      expect(leaseGpuDetectionJobService.restartForUpdatedDeployment).toHaveBeenCalledWith({ walletId: wallet.id, dseq: "100", updatedAt: expect.any(Date) });
      expect(pushed).toBeLessThan(probeJobService.restartForUpdatedDeployment.mock.invocationCallOrder[0]);
      expect(pushed).toBeLessThan(leaseGpuDetectionJobService.restartForUpdatedDeployment.mock.invocationCallOrder[0]);
    });

    it("leaves an established wallet's probe schedule alone", async () => {
      const { service, ability, probeJobService } = setup();

      await service.applySavedPatch(savedPatch, ability);

      expect(probeJobService.restartForUpdatedDeployment).not.toHaveBeenCalled();
    });

    it("updates nothing and pushes nothing when the saved token will not open", async () => {
      const { service, ability, sdlSecretsService, signerService, providerService } = setup();
      sdlSecretsService.openStored.mockRejectedValue(createError(500, SECRET_UNREADABLE_ERROR_MESSAGE));

      await expect(service.applySavedPatch(savedPatch, ability)).rejects.toMatchObject({ status: 500, message: SECRET_UNREADABLE_ERROR_MESSAGE });
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(providerService.sendManifest).not.toHaveBeenCalled();
    });

    it("updates nothing and pushes nothing when the saved definition no longer resolves", async () => {
      const { service, ability, sdlService, signerService, providerService } = setup();
      sdlService.generateResolvedManifest.mockResolvedValue({
        ok: false,
        value: [
          { schemaPath: "", instancePath: "", keyword: "sdl-reference", params: {}, message: 'no value supplied for SDL Reference "ac-secret://API_TOKEN"' }
        ]
      });

      await expect(service.applySavedPatch(savedPatch, ability)).rejects.toMatchObject({ status: 400 });
      expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
      expect(providerService.sendManifest).not.toHaveBeenCalled();
    });

    it("applies a patch naming no wallet with the wallet of the member who saved it", async () => {
      const { service, ability, walletReaderService } = setup();

      await service.applySavedPatch(savedPatch, ability);

      expect(walletReaderService.getWalletByUserId).toHaveBeenCalledWith("user-1");
      expect(walletReaderService.getWalletById).not.toHaveBeenCalled();
    });

    describe("a patch saved through an organization's wallet", () => {
      const organizationWallet: WalletInitialized = { ...wallet, id: 42, address: "akash1team", userId: null, organizationId: "organization-1" };
      const organizationPatch = { ...savedPatch, walletId: organizationWallet.id };

      it("applies it with the wallet it names rather than a wallet of the member who saved it", async () => {
        const { service, ability, walletReaderService, deploymentReaderService } = setup();
        walletReaderService.getWalletById.mockResolvedValue(organizationWallet);

        await service.applySavedPatch(organizationPatch, ability);

        expect(walletReaderService.getWalletById).toHaveBeenCalledWith(42);
        expect(walletReaderService.getWalletByUserId).not.toHaveBeenCalled();
        expect(deploymentReaderService.findByWalletAndDseqWithoutProviderStatus).toHaveBeenCalledWith(organizationWallet, "100");
      });

      it("reads the saved row and opens its token under the member who filed the deployment", async () => {
        const { service, ability, walletReaderService, signerService, scopedSettingRepository, sdlSecretsService } = setup();
        walletReaderService.getWalletById.mockResolvedValue(organizationWallet);
        signerService.filedUserIdOf.mockResolvedValue("filer-1");

        await service.applySavedPatch(organizationPatch, ability);

        expect(signerService.filedUserIdOf).toHaveBeenCalledWith(organizationWallet, "user-1", "100");
        expect(scopedSettingRepository.findOneBy).toHaveBeenCalledWith({ userId: "filer-1", dseq: "100" });
        expect(sdlSecretsService.openStored).toHaveBeenCalledWith({
          userId: "filer-1",
          organizationId: "organization-of-the-row",
          dseq: "100",
          sealedSecrets: "stored.token.aaa.bbb.ccc"
        });
      });

      it("updates the chain and pushes the manifest with the organization's wallet, for the member who saved the patch", async () => {
        const { service, ability, walletReaderService, signerService, rpcMessageService, providerService } = setup({ onChainHash: "c3RhbGU=" });
        walletReaderService.getWalletById.mockResolvedValue(organizationWallet);
        const updateMsg = { typeUrl: "/update", value: MsgUpdateDeployment.fromPartial({}) };
        rpcMessageService.getUpdateDeploymentMsg.mockReturnValue(updateMsg);

        await service.applySavedPatch(organizationPatch, ability);

        expect(rpcMessageService.getUpdateDeploymentMsg).toHaveBeenCalledWith(expect.objectContaining({ owner: "akash1team", dseq: "100" }));
        expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledWith(organizationWallet, [updateMsg], { actingUserId: "user-1" });
        expect(providerService.toProviderAuth).toHaveBeenCalledWith({ walletId: 42, provider: "provider-1" });
      });

      it("applies nothing once the deployment is outside the projects of the member who saved it", async () => {
        const { service, ability, walletReaderService, signerService, sdlSecretsService, providerService } = setup({ onChainHash: "c3RhbGU=" });
        walletReaderService.getWalletById.mockResolvedValue(organizationWallet);
        signerService.filedUserIdOf.mockRejectedValue(createError(403, "outside"));

        await expect(service.applySavedPatch(organizationPatch, ability)).rejects.toMatchObject({ status: 403 });

        expect(sdlSecretsService.openStored).not.toHaveBeenCalled();
        expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
        expect(providerService.sendManifest).not.toHaveBeenCalled();
      });
    });
  });

  describe("recordDefinitionByUserIdAndDseq", () => {
    const COMMITTED_VERSION = new Uint8Array([1, 2, 3]);

    it("takes no value out of an sdl whose anchors expand it past the largest submittable sdl", async () => {
      const { service, scopedSettingRepository, sdlSecretsDerivationService, ability } = setup({ sourceSetting: undefined });
      const derive = vi.spyOn(sdlSecretsDerivationService, "derive");

      await expect(service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: SDL_ALIASING_ONE_SCALAR }, ability)).rejects.toMatchObject({
        status: 400
      });

      expect(derive).not.toHaveBeenCalled();
      expect(scopedSettingRepository.recordDefinitionIfAbsent).not.toHaveBeenCalled();
    });

    it("records nothing for an organization's deployment outside the caller's projects", async () => {
      const { service, signerService, walletReaderService, scopedSettingRepository, sdlSecretsService, ability } = setup({ sourceSetting: undefined });
      walletReaderService.getWalletByUserId.mockResolvedValue({ ...wallet, userId: null, organizationId: "organization-1" });
      signerService.filedUserIdOf.mockRejectedValue(createError(403, "outside"));

      await expect(service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS }, ability)).rejects.toMatchObject({ status: 403 });

      expect(scopedSettingRepository.findOneBy).not.toHaveBeenCalled();
      expect(sdlSecretsService.sealForStorage).not.toHaveBeenCalled();
      expect(scopedSettingRepository.recordDefinitionIfAbsent).not.toHaveBeenCalled();
    });

    it("records the stored sdl, the manifest version the chain commits and the token it sealed", async () => {
      const { service, scopedSettingRepository, ability } = setup({
        sourceSetting: undefined,
        manifestVersion: COMMITTED_VERSION,
        sealedSecrets: SEALED_TOKEN
      });

      const result = await service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS }, ability);

      expect(scopedSettingRepository.recordDefinitionIfAbsent).toHaveBeenCalledWith({
        userId: "user-1",
        dseq: "100",
        sdl: expect.stringContaining("API_TOKEN=ac-secret://s0_e0"),
        manifestVersion: "AQID",
        sealedSecrets: SEALED_TOKEN,
        closed: false
      });
      expect(result).toEqual({ sdl: expect.stringContaining("API_TOKEN=ac-secret://s0_e0"), manifestVersion: "AQID" });
    });

    it("broadcasts nothing and contacts no provider", async () => {
      const { service, signerService, providerService, deploymentReaderService, ability } = setup({
        sourceSetting: undefined,
        manifestVersion: COMMITTED_VERSION
      });

      await service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS }, ability);

      expect(signerService.executeDerivedDecodedTxByUserId).not.toHaveBeenCalled();
      expect(providerService.sendManifest).not.toHaveBeenCalled();
      expect(providerService.toProviderAuth).not.toHaveBeenCalled();
      expect(deploymentReaderService.findByWalletAndDseq).not.toHaveBeenCalled();
    });

    it("reads the definition and writes it through the caller's own ability", async () => {
      const { service, deploymentSettingRepository, ability } = setup({ sourceSetting: undefined, manifestVersion: COMMITTED_VERSION });

      await service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS }, ability);

      expect(deploymentSettingRepository.accessibleBy).toHaveBeenCalledWith(ability, "read");
      expect(deploymentSettingRepository.accessibleBy).toHaveBeenCalledWith(ability, "update");
    });

    it("records a closed deployment's definition on a row marked closed", async () => {
      const { service, scopedSettingRepository, ability } = setup({
        sourceSetting: undefined,
        manifestVersion: COMMITTED_VERSION,
        onChainState: "closed"
      });

      await service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS }, ability);

      expect(scopedSettingRepository.recordDefinitionIfAbsent).toHaveBeenCalledWith(expect.objectContaining({ closed: true }));
    });

    it("fills a row that holds no definition yet", async () => {
      const { service, scopedSettingRepository, ability } = setup({
        sourceSetting: mock<DeploymentSettingsOutput>({ sdl: null, manifestVersion: null, sealedSecrets: null }),
        manifestVersion: COMMITTED_VERSION
      });

      await service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS }, ability);

      expect(scopedSettingRepository.recordDefinitionIfAbsent).toHaveBeenCalledTimes(1);
    });

    it("keeps env values as submitted and seals only the registry credentials when the request carries a seal", async () => {
      const { service, scopedSettingRepository, storedSecrets, ability } = setup({ sourceSetting: undefined, manifestVersion: COMMITTED_VERSION });

      await service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS, sealedSecrets: CLIENT_SEAL }, ability);

      const { sdl } = scopedSettingRepository.recordDefinitionIfAbsent.mock.calls[0][0];
      expect(sdl).toContain(`API_TOKEN=${ENV_VALUE}`);
      expect(sdl).not.toContain(REGISTRY_PASSWORD);
      expect(storedSecrets()).toEqual({ s0_c_username: REGISTRY_USERNAME, s0_c_password: REGISTRY_PASSWORD });
    });

    it("seals every value the sdl carries when the request carries no seal", async () => {
      const { service, storedSecrets, ability } = setup({ sourceSetting: undefined, manifestVersion: COMMITTED_VERSION });

      await service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS }, ability);

      expect(storedSecrets()).toEqual({ s0_e0: ENV_VALUE, s0_c_username: REGISTRY_USERNAME, s0_c_password: REGISTRY_PASSWORD });
    });

    it("stores the supplied values beside the credentials it took out, sealed against the dseq it records", async () => {
      const supplied = { TOKEN: faker.string.alphanumeric(20) };
      const { service, sdlSecretsService, ability } = setup({ sourceSetting: undefined, manifestVersion: COMMITTED_VERSION, received: supplied });

      await service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: SDL_REFERENCING_A_SUPPLIED_VALUE, sealedSecrets: CLIENT_SEAL }, ability);

      expect(sdlSecretsService.sealForStorage).toHaveBeenCalledWith({
        userId: "user-1",
        teamId: null,
        dseq: "100",
        secrets: { ...supplied, s0_c_username: REGISTRY_USERNAME, s0_c_password: REGISTRY_PASSWORD }
      });
    });

    it("opens the seal against the submitted sdl and compares the manifest it resolves with the supplied values", async () => {
      const supplied = { TOKEN: faker.string.alphanumeric(20) };
      const { service, sdlSecretsService, sdlService, ability } = setup({ sourceSetting: undefined, manifestVersion: COMMITTED_VERSION, received: supplied });

      await service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: SDL_REFERENCING_A_SUPPLIED_VALUE, sealedSecrets: CLIENT_SEAL }, ability);

      expect(sdlSecretsService.receive).toHaveBeenCalledWith(expect.objectContaining({ rawSdl: SDL_REFERENCING_A_SUPPLIED_VALUE, sealedSecrets: CLIENT_SEAL }));
      expect(sdlService.generateResolvedManifest).toHaveBeenCalledWith({ sdl: SDL_REFERENCING_A_SUPPLIED_VALUE, secrets: supplied });
    });

    it("compares the version of a usdc-priced sdl restated in uact, opening the seal against the sdl as submitted", async () => {
      const { service, sdlSecretsService, sdlService, ability } = setup({ sourceSetting: undefined, manifestVersion: COMMITTED_VERSION });

      await service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: SDL_PRICED_IN_USDC, sealedSecrets: CLIENT_SEAL }, ability);

      expect(sdlSecretsService.receive).toHaveBeenCalledWith(expect.objectContaining({ rawSdl: SDL_PRICED_IN_USDC }));
      const { sdl: resolvedSdl } = sdlService.generateResolvedManifest.mock.calls[0][0];
      expect(yaml.raw<SDLInput>(resolvedSdl).profiles.placement.dcloud.pricing.web).toEqual({ denom: "uact", amount: 1000 });
    });

    it("stores a usdc-priced sdl restated in uact", async () => {
      const { service, scopedSettingRepository, ability } = setup({ sourceSetting: undefined, manifestVersion: COMMITTED_VERSION });

      const result = await service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: SDL_PRICED_IN_USDC }, ability);

      const { sdl } = scopedSettingRepository.recordDefinitionIfAbsent.mock.calls[0][0];
      expect(yaml.raw<SDLInput>(sdl).profiles.placement.dcloud.pricing.web).toEqual({ denom: "uact", amount: 1000 });
      expect(result.sdl).toBe(sdl);
    });

    it.each([
      ["priced in neither usdc denom", SDL_WITH_SECRETS],
      ["without profiles", 'version: "2.0"'],
      ["without a document", ""]
    ])("resolves an sdl %s as submitted", async (_, submittedSdl) => {
      const { service, sdlService, ability } = setup({ sourceSetting: undefined, manifestVersion: COMMITTED_VERSION });

      await service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: submittedSdl }, ability);

      expect(sdlService.generateResolvedManifest).toHaveBeenCalledWith(expect.objectContaining({ sdl: submittedSdl }));
    });

    it("holds a trialing wallet to no trial limit, since recording creates nothing", async () => {
      const { service, sdlService, ability } = setup({ sourceSetting: undefined, manifestVersion: COMMITTED_VERSION, isTrialing: true });

      await service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS }, ability);

      expect(sdlService.generateResolvedManifest).toHaveBeenCalledWith(expect.not.objectContaining({ isTrialing: true }));
    });

    it("refuses an sdl whose manifest version is not the one the chain commits, sealing and recording nothing", async () => {
      const { service, sdlSecretsService, scopedSettingRepository, ability } = setup({ sourceSetting: undefined, manifestVersion: new Uint8Array([9, 9, 9]) });

      await expect(service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS }, ability)).rejects.toMatchObject({
        status: 422,
        errorCode: "deployment_definition_mismatch"
      });

      expect(sdlSecretsService.sealForStorage).not.toHaveBeenCalled();
      expect(scopedSettingRepository.recordDefinitionIfAbsent).not.toHaveBeenCalled();
    });

    it("answers 503 rather than a mismatch when only the database fallback could describe the deployment", async () => {
      const { service, scopedSettingRepository, ability } = setup({
        sourceSetting: undefined,
        manifestVersion: COMMITTED_VERSION,
        onChainHash: "unknown_value"
      });

      await expect(service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS }, ability)).rejects.toMatchObject({ status: 503 });

      expect(scopedSettingRepository.recordDefinitionIfAbsent).not.toHaveBeenCalled();
    });

    it("refuses to record over a definition the console already holds, before opening any seal", async () => {
      const { service, sdlSecretsService, scopedSettingRepository, ability } = setup({ manifestVersion: COMMITTED_VERSION });

      await expect(
        service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS, sealedSecrets: CLIENT_SEAL }, ability)
      ).rejects.toMatchObject({
        status: 409,
        errorCode: "deployment_definition_exists"
      });

      expect(sdlSecretsService.receive).not.toHaveBeenCalled();
      expect(scopedSettingRepository.recordDefinitionIfAbsent).not.toHaveBeenCalled();
    });

    it("refuses a definition another request recorded between the read and the write", async () => {
      const { service, ability } = setup({ sourceSetting: undefined, manifestVersion: COMMITTED_VERSION, definitionRecordedConcurrently: true });

      await expect(service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS }, ability)).rejects.toMatchObject({
        status: 409,
        errorCode: "deployment_definition_exists"
      });
    });

    it("answers 404 for a deployment the caller does not hold before opening the seal it carries", async () => {
      const { service, deploymentReaderService, sdlSecretsService, ability } = setup({ sourceSetting: undefined, manifestVersion: COMMITTED_VERSION });
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockRejectedValue(new NotFound("Deployment not found"));

      await expect(
        service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS, sealedSecrets: CLIENT_SEAL }, ability)
      ).rejects.toMatchObject({
        status: 404
      });

      expect(sdlSecretsService.receive).not.toHaveBeenCalled();
      expect(sdlSecretsService.sealForStorage).not.toHaveBeenCalled();
    });

    it("answers 503 for a deployment only the database fallback describes before opening the seal it carries", async () => {
      const { service, sdlSecretsService, ability } = setup({ sourceSetting: undefined, manifestVersion: COMMITTED_VERSION, onChainHash: "unknown_value" });

      await expect(
        service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS, sealedSecrets: CLIENT_SEAL }, ability)
      ).rejects.toMatchObject({
        status: 503
      });

      expect(sdlSecretsService.receive).not.toHaveBeenCalled();
    });

    it("refuses an sdl that is not yaml before reading the chain", async () => {
      const { service, deploymentReaderService, ability } = setup({ sourceSetting: undefined, manifestVersion: COMMITTED_VERSION });

      await expect(service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: MALFORMED_SDL_CARRYING_A_VALUE }, ability)).rejects.toMatchObject({
        status: 400
      });

      expect(deploymentReaderService.findByWalletAndDseqWithoutProviderStatus).not.toHaveBeenCalled();
    });

    it("says whether a token was written rather than what it was when persistence fails", async () => {
      const { service, scopedSettingRepository, logger, ability } = setup({
        sourceSetting: undefined,
        manifestVersion: COMMITTED_VERSION,
        sealedSecrets: SEALED_TOKEN
      });
      scopedSettingRepository.recordDefinitionIfAbsent.mockRejectedValue(new Error("write failed"));

      await expect(service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS }, ability)).rejects.toThrow("write failed");

      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ event: "DEPLOYMENT_DEFINITION_PERSISTENCE_FAILED", userId: "user-1", dseq: "100", hasSealedSecrets: true })
      );
      expect(loggedTextOf(logger)).not.toContain(SEALED_TOKEN);
    });

    it("logs what it recorded without the sdl or any value", async () => {
      const { service, logger, ability } = setup({ sourceSetting: undefined, manifestVersion: COMMITTED_VERSION });

      await service.recordDefinitionByUserIdAndDseq("user-1", "100", { sdl: SDL_WITH_SECRETS }, ability);

      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_DEFINITION_RECORDED", userId: "user-1", dseq: "100" }));
      expect(loggedTextOf(logger)).not.toContain(ENV_VALUE);
      expect(loggedTextOf(logger)).not.toContain("API_TOKEN");
    });
  });

  function setup(input?: {
    defaultDeposit?: number;
    transactionRuns?: boolean;
    compensationEnqueued?: boolean;
    compensationWaiting?: boolean;
    definitionDeleted?: boolean;
    recordedVersion?: string | null;
    onChainVersion?: string;
    manifestVersion?: Uint8Array;
    received?: SdlSecrets;
    inherited?: SdlSecrets;
    inheritanceError?: Error;
    maxCount?: number;
    sealedSecrets?: string | null;
    storedSdl?: string;
    storedRuntimeLimitHours?: number | null;
    sourceSetting?: DeploymentSettingsOutput;
    isTrialing?: boolean;
    serviceNames?: string[];
    onChainGroupSpecs?: OnChainGroupSpec[] | null;
    onChainState?: string;
    onChainHash?: string;
    definitionRecordedConcurrently?: boolean;
    filingProjectId?: string;
    storedManifestVersion?: string;
    held?: SdlSecrets;
    wallet?: WalletInitialized;
    definitionFiledBy?: string;
    acceptedOwner?: string;
    acceptedMessageDseq?: string;
    isTemplateMarketplaceOn?: boolean;
    definitionTemplateId?: string;
  }) {
    const activeWallet = input?.wallet ?? wallet;
    const signerService = mock<ManagedSignerService>();
    signerService.filedUserIdOf.mockImplementation(async (_wallet, actingUserId) => actingUserId);
    const sdlService = mock<SdlService>();
    const billingConfig: MockProxy<BillingConfigService> = mockConfigService<BillingConfigService>({
      DEPLOYMENT_GRANT_DENOM: "uakt",
      TX_SIGNER_REQUEST_TIMEOUT_MS: SIGNER_REQUEST_TIMEOUT_MS
    });
    const rpcMessageService = mock<RpcMessageService>();
    const messageBuilder = new RpcMessageService(billingConfig);
    rpcMessageService.getCreateDeploymentMsg.mockImplementation(options => messageBuilder.getCreateDeploymentMsg(options));
    const providerService = mock<ProviderService>();
    const deploymentReaderService = mock<DeploymentReaderService>();
    const walletReaderService = mock<WalletReaderService>();
    const staleDeploymentsCleaner = mock<StaleManagedDeploymentsCleanerService>();
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);
    const deploymentConfig: MockProxy<DeploymentConfigService> = mockConfigService<DeploymentConfigService>({
      DEPLOYMENT_DEFAULT_DEPOSIT: input?.defaultDeposit ?? 0.5,
      UNBACKED_DEPLOYMENT_SETTING_GRACE_IN_MIN: GRACE_IN_MIN,
      UNBACKED_DEPLOYMENT_SETTING_RETRY_LIMIT: RETRY_LIMIT,
      UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_IN_SEC: RETRY_DELAY_IN_SEC,
      UNBACKED_DEPLOYMENT_SETTING_RETRY_DELAY_MAX_IN_MIN: RETRY_DELAY_MAX_IN_MIN
    });
    const deploymentSettingRepository = mock<DeploymentSettingRepository>();
    deploymentSettingRepository.upsertDefinition.mockResolvedValue(DEPLOYMENT_SETTING_ID);
    const definition = mock<DeploymentSettingsOutput>({
      id: DEPLOYMENT_SETTING_ID,
      userId: input?.definitionFiledBy ?? "user-1",
      organizationId: "personal-organization-1",
      dseq: ACCEPTED_DSEQ,
      projectId: input?.filingProjectId ?? null,
      manifestVersion: input?.recordedVersion === undefined ? RECORDED_VERSION : input.recordedVersion,
      templateId: input?.definitionTemplateId ?? null,
      templateVersionId: null,
      createdAt: RECORDED_AT,
      updatedAt: LAST_CREATE_ATTEMPT_AT
    });
    deploymentSettingRepository.findOneOfWallet.mockResolvedValue(input?.definitionDeleted ? undefined : definition);
    const scopedSettingRepository = mock<DeploymentSettingRepository>();
    scopedSettingRepository.findOneBy.mockResolvedValue(
      "sourceSetting" in (input ?? {})
        ? input!.sourceSetting
        : mock<DeploymentSettingsOutput>({
            sdl: input?.storedSdl ?? SDL_OF_A_REDEPLOY,
            runtimeLimitHours: input?.storedRuntimeLimitHours ?? null,
            sealedSecrets: "stored.token.aaa.bbb.ccc",
            organizationId: "organization-of-the-row",
            manifestVersion: input?.storedManifestVersion ?? savedVersion
          })
    );
    scopedSettingRepository.recordDefinitionIfAbsent.mockResolvedValue(input?.definitionRecordedConcurrently ? undefined : DEPLOYMENT_SETTING_ID);
    deploymentSettingRepository.accessibleBy.mockReturnValue(scopedSettingRepository);
    const txService = mock<TxService>();
    txService.transaction.mockImplementation(async cb => (input?.transactionRuns === false ? (undefined as never) : await cb()));
    txService.outsideTransaction.mockImplementation(async cb => await cb());
    const jobQueueService = mock<JobQueueService>();
    jobQueueService.enqueue.mockResolvedValue(input?.compensationEnqueued === false ? null : COMPENSATION_JOB_ID);
    jobQueueService.hasWaitingSingleton.mockResolvedValue(input?.compensationWaiting ?? input?.compensationEnqueued !== false);
    const deploymentHttpService = mock<DeploymentHttpService>();
    deploymentHttpService.findByOwnerAndDseq.mockResolvedValue(
      input?.onChainVersion
        ? createDeploymentInfoSeed({ owner: activeWallet.address, dseq: ACCEPTED_DSEQ, version: input.onChainVersion })
        : createDeploymentInfoErrorSeed({ code: 5, message: "deployment not found" })
    );
    const chainErrorService = new ChainErrorService(mock<BalanceHttpService>(), billingConfig, mock<TxManagerService>());
    const deploymentPresenceService = mock<DeploymentPresenceService>();
    const userGpuBidCheckService = mock<UserGpuBidCheckService>();
    const userRepository = mock<UserRepository>();
    const featureFlagsService = mock<FeatureFlagsService>();
    featureFlagsService.isEnabled.mockReturnValue(input?.isTemplateMarketplaceOn ?? true);
    const marketplaceTemplateService = mock<MarketplaceTemplateService>();
    marketplaceTemplateService.findDeployableVersion.mockImplementation(async versionId => ({ templateId: TEMPLATE_ID, versionId }));
    const templateUsageEventRepository = mock<TemplateUsageEventRepository>();
    templateUsageEventRepository.record.mockResolvedValue(true);
    const templateUsageService = new TemplateUsageService(
      templateUsageEventRepository,
      mock<UserWalletRepository>(),
      mock<DeploymentSettingRepository>(),
      mock<JobQueueService>(),
      mockConfigService<CoreConfigService>({ NETWORK: "mainnet" }),
      txService,
      mock<ExecutionContextService>(),
      mock<AnalyticsService>(),
      mock<FeatureFlagsService>(),
      createLogger
    );
    vi.spyOn(templateUsageService, "recordDeployed");
    deploymentPresenceService.isOnChain.mockResolvedValue(!!input?.onChainVersion);
    const accepted: AcceptedDeploymentCreate = {
      userId: "user-1",
      walletId: activeWallet.id,
      dseq: ACCEPTED_DSEQ,
      message: encodeCreateDeploymentMessage(
        messageBuilder.getCreateDeploymentMsg({
          owner: input?.acceptedOwner ?? activeWallet.address,
          dseq: input?.acceptedMessageDseq ?? ACCEPTED_DSEQ,
          groups: [],
          hash: new Uint8Array([4, 5, 6]),
          denom: "uakt",
          amount: 500_000
        }).value
      )
    };

    const sdlSecretsService = mock<SdlSecretsService>();
    /** Real rather than doubled, because what every stored-sdl assertion below measures is the document this produces. */
    const sdlSecretsDerivationService = new SdlSecretsDerivationService(new SdlReferenceService());
    sdlSecretsService.receive.mockResolvedValue({ ok: true, value: input?.received ?? {} });
    sdlSecretsService.sealForStorage.mockResolvedValue(input?.sealedSecrets ?? null);
    sdlSecretsService.openStored.mockResolvedValue(input?.held ?? {});

    const maxCount = input?.maxCount;
    sdlSecretsService.assertStorable.mockImplementation(secrets => {
      if (maxCount !== undefined && Object.keys(secrets).length > maxCount) {
        throw createError(400, `At most ${maxCount} secrets may be carried by one deployment, counting those inherited from another`);
      }
    });

    const sdlSecretsInheritanceService = mock<SdlSecretsInheritanceService>();
    if (input?.inheritanceError) sdlSecretsInheritanceService.open.mockRejectedValue(input.inheritanceError);
    else sdlSecretsInheritanceService.open.mockResolvedValue(input?.inherited ?? {});

    const resolvedWallet = input?.isTrialing ? { ...activeWallet, isTrialing: true } : activeWallet;
    walletReaderService.getWalletByUserId.mockResolvedValue(resolvedWallet);
    walletReaderService.getWalletById.mockResolvedValue(resolvedWallet);
    const probeJobService = mock<TrialWorkloadProbeJobService>();
    const leaseGpuDetectionJobService = mock<LeaseGpuDetectionJobService>();
    const activityService = mock<ActivityService>();
    const deploymentProjectService = mock<DeploymentProjectService>();
    deploymentProjectService.resolveFilingProject.mockResolvedValue(input?.filingProjectId);
    const deploymentOrganizationActivityService = mock<DeploymentOrganizationActivityService>();
    const depositLedger = mock<DeploymentDepositLedgerService>();
    sdlService.parse.mockReturnValue({ ok: true, value: parsedSdlValue } as any);
    sdlService.generateManifest.mockResolvedValue({ ok: true, value: manifestValue } as any);
    sdlService.generateManifestVersion.mockResolvedValue(new Uint8Array([4, 5, 6]));
    const resolvedManifest = input?.serviceNames
      ? { ...resolvedManifestValue, groups: [{ name: "resolved-group", services: input.serviceNames.map(name => ({ name, expose: [{ global: true }] })) }] }
      : resolvedManifestValue;
    sdlService.generateResolvedManifest.mockResolvedValue({
      ok: true,
      value: { manifest: resolvedManifest, manifestVersion: input?.manifestVersion ?? new Uint8Array([4, 5, 6]) }
    } as any);
    deploymentReaderService.findByWalletAndDseq.mockResolvedValue(deploymentData);
    deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockResolvedValue({
      ...deploymentData,
      deployment: {
        ...deploymentData.deployment,
        state: input?.onChainState ?? deploymentData.deployment.state,
        hash: input?.onChainHash ?? deploymentData.deployment.hash
      }
    });
    const unchangedGroupSpecs = [{ ...createDeploymentInfoGroupSeed({ name: "resolved-group" }).group_spec, resources: [] }];
    deploymentReaderService.findWithGroupSpecsByWalletAndDseq.mockResolvedValue({
      deployment: deploymentData,
      groupSpecs: input?.onChainGroupSpecs === undefined ? unchangedGroupSpecs : input.onChainGroupSpecs
    });

    const service = new DeploymentWriterService(
      signerService,
      rpcMessageService,
      sdlService,
      billingConfig,
      providerService,
      deploymentReaderService,
      walletReaderService,
      staleDeploymentsCleaner,
      createLogger,
      deploymentConfig,
      deploymentSettingRepository,
      txService,
      jobQueueService,
      sdlSecretsService,
      sdlSecretsDerivationService,
      new SdlPatchService(),
      new SdlReferenceService(),
      sdlSecretsInheritanceService,
      probeJobService,
      leaseGpuDetectionJobService,
      activityService,
      deploymentProjectService,
      deploymentOrganizationActivityService,
      depositLedger,
      deploymentHttpService,
      chainErrorService,
      deploymentPresenceService,
      userGpuBidCheckService,
      userRepository,
      featureFlagsService,
      marketplaceTemplateService,
      templateUsageService
    );

    function storedSecrets() {
      return vi.mocked(sdlSecretsService.sealForStorage).mock.calls[0][0].secrets;
    }

    return {
      service,
      signerService,
      rpcMessageService,
      sdlService,
      billingConfig,
      providerService,
      deploymentReaderService,
      walletReaderService,
      staleDeploymentsCleaner,
      logger,
      createLogger,
      deploymentConfig,
      deploymentSettingRepository,
      txService,
      jobQueueService,
      sdlSecretsService,
      sdlSecretsInheritanceService,
      scopedSettingRepository,
      probeJobService,
      leaseGpuDetectionJobService,
      activityService,
      deploymentProjectService,
      deploymentOrganizationActivityService,
      depositLedger,
      deploymentHttpService,
      deploymentPresenceService,
      userGpuBidCheckService,
      userRepository,
      featureFlagsService,
      marketplaceTemplateService,
      templateUsageService,
      templateUsageEventRepository,
      sdlSecretsDerivationService,
      definition,
      accepted,
      ability: mock<AnyAbility>(),
      storedSecrets
    };
  }
});
