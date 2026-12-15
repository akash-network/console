import type { SDLInput, ValidationError } from "@akashnetwork/chain-sdk";
import { manifestToSortedJSON } from "@akashnetwork/chain-sdk";
import type { GroupSpec } from "@akashnetwork/chain-sdk/private-types/akash.v1beta4";
import { DeploymentHttpService } from "@akashnetwork/http-sdk";
import type { AnyAbility } from "@casl/ability";
import { addMinutes } from "date-fns";
import { HTTPException } from "hono/http-exception";
import createError from "http-errors";
import { dump } from "js-yaml";
import { randomUUID } from "node:crypto";
import { inject, singleton } from "tsyringe";

import { deploymentCloseDedupeKeyOf } from "@src/activity/lib/dedupe-key/dedupe-key";
import type { DeploymentChanges } from "@src/activity/model-schemas";
import { isDedupeKeyTaken } from "@src/activity/repositories/activity/activity.repository";
import { ActivityService } from "@src/activity/services/activity/activity.service";
import type { UserWalletOutput, WalletInitialized } from "@src/billing/repositories";
import { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { ChainErrorService } from "@src/billing/services/chain-error/chain-error.service";
import {
  DeploymentDepositLedgerService,
  MESSAGE_SIGNER_MISMATCH_ERROR_CODE
} from "@src/billing/services/deployment-deposit-ledger/deployment-deposit-ledger.service";
import { ManagedSignerService } from "@src/billing/services/managed-signer/managed-signer.service";
import { RpcMessageService } from "@src/billing/services/rpc-message-service/rpc-message.service";
import { WalletReaderService } from "@src/billing/services/wallet-reader/wallet-reader.service";
import { type CreateLogger, JOB_NAME, JobQueueService, LOGGER_FACTORY, TxService } from "@src/core";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { MAX_SUBMITTED_SDL_LENGTH, SDL_MAX_LENGTH } from "@src/deployment/config/sdl.config";
import {
  assignsAnyServiceField,
  CreateDeploymentAcceptedResponse,
  CreateDeploymentDefinitionInput,
  CreateDeploymentDefinitionResponse,
  CreateDeploymentInput,
  CreateDeploymentResponse,
  DeploymentResponse,
  PatchDeploymentAcceptedResponse,
  PatchDeploymentRequest,
  PatchDeploymentResponse,
  ReplaceDeploymentDefinitionAcceptedResponse,
  ReplaceDeploymentDefinitionInput,
  ReplaceDeploymentDefinitionResponse,
  UpdateDeploymentRequest
} from "@src/deployment/http-schemas/deployment.schema";
import { DeploymentSettingRepository, type DeploymentSettingsOutput } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import {
  APPLY_DEPLOYMENT_UPDATE_RETRY_OPTIONS,
  ApplyDeploymentUpdate,
  applyDeploymentUpdateKeyFor
} from "@src/deployment/services/apply-deployment-update/apply-deployment-update.job";
import { CLOSE_DEPLOYMENT_RETRY_OPTIONS, CloseDeployment, closeDeploymentKeyFor } from "@src/deployment/services/close-deployment/close-deployment.job";
import { CREATE_DEPLOYMENT_RETRY_OPTIONS, CreateDeployment, createDeploymentKeyFor } from "@src/deployment/services/create-deployment/create-deployment.job";
import {
  DeleteUnbackedDeploymentSetting,
  lastCreateAttemptOf,
  unbackedDeploymentSettingKeyFor,
  unbackedDeploymentSettingRetryOptions
} from "@src/deployment/services/delete-unbacked-deployment-setting/delete-unbacked-deployment-setting.handler";
import {
  type ConsoleClose,
  DeploymentOrganizationActivityService
} from "@src/deployment/services/deployment-organization-activity/deployment-organization-activity.service";
import { DeploymentPresenceService } from "@src/deployment/services/deployment-presence/deployment-presence.service";
import { DeploymentProjectService } from "@src/deployment/services/deployment-project/deployment-project.service";
import { LeaseGpuDetectionJobService } from "@src/deployment/services/lease-gpu-detection-job/lease-gpu-detection-job.service";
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
import { type ResolvedSdl, SdlService } from "@src/deployment/services/sdl/sdl.service";
import { SdlPatchService } from "@src/deployment/services/sdl-patch/sdl-patch.service";
import { MAX_ECHOED_REFERENCE_LENGTH, SdlReferenceService } from "@src/deployment/services/sdl-reference/sdl-reference.service";
import {
  type ReceiveSdlSecretsResult,
  type SdlSecretsRequest,
  SdlSecretsService,
  unreferencedNameError
} from "@src/deployment/services/sdl-secrets/sdl-secrets.service";
import { SdlSecretsDerivationService, type SealedEnv, sealedEnvOf } from "@src/deployment/services/sdl-secrets-derivation/sdl-secrets-derivation.service";
import { SdlSecretsInheritanceService } from "@src/deployment/services/sdl-secrets-inheritance/sdl-secrets-inheritance.service";
import type { SdlSecrets } from "@src/deployment/services/sdl-secrets-unsealer/sdl-secrets-unsealer.service";
import { UserGpuBidCheckService } from "@src/deployment/services/user-gpu-bid-check/user-gpu-bid-check.service";
import { findGroupWithChangedResources, type OnChainGroupSpec } from "@src/deployment/utils/changed-group-resources/changed-group-resources";
import { closedActivityOf, type CloseKey, failedCloseActivityOf, pendingCloseActivityOf } from "@src/deployment/utils/close-activity/close-activity";
import { createdActivityOf, creatingActivityOf, failedCreateActivityOf } from "@src/deployment/utils/create-activity/create-activity";
import {
  type CreateDeploymentMessage,
  decodeCreateDeploymentMessage,
  encodeCreateDeploymentMessage
} from "@src/deployment/utils/create-deployment-message/create-deployment-message";
import { deploymentChangesOf } from "@src/deployment/utils/deployment-changes/deployment-changes";
import { deriveDeploymentName } from "@src/deployment/utils/deployment-name/deployment-name";
import { restateUsdcPricesInUact } from "@src/deployment/utils/price-denom/price-denom";
import type { StorableSdl, StoredSdlPosition, StoredSdlRefusal } from "@src/deployment/utils/sdl-for-storage/sdl-for-storage";
import {
  exceedsSubmittableLength,
  EXPANDED_SDL_TOO_LARGE_MESSAGE,
  parseSdlForStorage,
  sdlForStorage,
  STORED_SDL_TOO_LARGE_MESSAGE,
  STORED_SDL_UNREADABLE_ERROR_CODE
} from "@src/deployment/utils/sdl-for-storage/sdl-for-storage";
import { findMissingGlobalExposure } from "@src/deployment/utils/sdl-manifest/sdl-manifest";
import { failedUpdateActivityOf, pendingUpdateActivityOf, renamedActivityOf, updatedActivityOf } from "@src/deployment/utils/update-activity/update-activity";
import { ProviderService } from "@src/provider/services/provider/provider.service";
import { MarketplaceTemplateService } from "@src/template-marketplace/services/marketplace-template/marketplace-template.service";
import { TemplateUsageService } from "@src/template-marketplace/services/template-usage/template-usage.service";
import { UserRepository } from "@src/user/repositories";
import { COSMOS_TX_CODE_OK } from "@src/utils/constants";
import { denomToUdenom } from "@src/utils/math";
import { TrialWorkloadProbeJobService } from "@src/workload-abuse/services/trial-workload-probe-job/trial-workload-probe-job.service";
import { DeploymentConfigService } from "../deployment-config/deployment-config.service";
import { DeploymentReaderService } from "../deployment-reader/deployment-reader.service";
import { UNKNOWN_DB_PLACEHOLDER } from "../fallback-deployment-reader/fallback-deployment-reader.service";
import { StaleManagedDeploymentsCleanerService } from "../stale-managed-deployments-cleaner/stale-managed-deployments-cleaner.service";

const SECRET_REFERENCE_KIND = "secret";

/** A seal made against a retired key also answers a bare 409, and only this one is cured by reloading the definition rather than resealing. */
const DEFINITION_CHANGED_ERROR_CODE = "deployment_definition_changed";

/** Lets a client tell an SDL that needs a new deployment from one that is merely invalid. */
const RESOURCES_CHANGED_ERROR_CODE = "deployment_resources_changed";

/** A deployment the console never recorded an SDL for has nothing to patch, and the SDL is deliberately not accepted from the request. */
const NOT_PATCHABLE_MESSAGE = "This deployment has no SDL recorded by the console, so there is nothing to patch";

const NOT_REPLACEABLE_MESSAGE =
  "This deployment has no SDL recorded by the console, so there is nothing to replace. Record the definition it runs with POST /v1/deployments/{dseq}/definition first";

/** Recording never replaces a held definition, whose stored token may carry values the caller cannot resupply. */
const DEFINITION_EXISTS_ERROR_CODE = "deployment_definition_exists";

/** Lets a client offer the update route for a definition that does not describe what the deployment runs. */
const DEFINITION_MISMATCH_ERROR_CODE = "deployment_definition_mismatch";

/** Lets a client tell a create that can only be made again from one that may still finish. */
const CREATE_EXPIRED_ERROR_CODE = "deployment_create_expired";

/** All creating an accepted deployment on chain needs; a job payload stores it as it is, so it must never carry a secret value. */
export type AcceptedDeploymentCreate = {
  /** The member who asked for the deployment, whose record it is filed under. */
  userId: string;
  /** The wallet the request resolved, which a job cannot find again from the member once it belongs to an organization. */
  walletId: number;
  dseq: string;
  message: string;
};

type CreateDeploymentRequester = {
  userId: string;
  /** Set for creates from the configure page, whose gpu deployments also count as checks of which providers bid. */
  recordGpuBids?: boolean;
  /** Set for a one-click deploy, whose provider Console picks and leases once the deployment is created. */
  autoLease?: boolean;
};

type CreateDeploymentTx = Awaited<ReturnType<ManagedSignerService["executeDecodedTxByUserWallet"]>>;

/** `assertMayStillSign` runs right before the create is sent, after a retry's chain read found nothing an earlier attempt landed, so a landed create still settles as created. */
type CreateOnChainOptions = { retry?: boolean; assertMayStillSign?: () => Promise<void> };

type CreateDeploymentMsg = ReturnType<RpcMessageService["getCreateDeploymentMsg"]>;

const TRIAL_ORPHAN_MAX_LIVE_BLOCKS = 0;

/** The project is read off the record the request filed, which only a project the caller could write to in the wallet's organization reaches. */
function filingOf(accepted: AcceptedDeploymentCreate, definition: DeploymentSettingsOutput): { actingUserId: string; filingProjectId?: string } {
  return { actingUserId: accepted.userId, filingProjectId: definition.projectId ?? undefined };
}

/** Who a close is made for: the console on its own, with its reason, or the member acting through the wallet. */
export type CloseRequest = ConsoleClose | MemberClose;

/** `assertMayStillSign` runs only once the chain shows the deployment still open, so a close an earlier attempt landed needs no signature to settle. */
type MemberClose = { actingUserId: string; assertMayStillSign?: () => Promise<void> };

/** A background job cannot find an organization's wallet from the user who asked for it, so its payload names the wallet. */
function organizationWalletOf(wallet: WalletInitialized): { walletId?: number } {
  return wallet.userId === null ? { walletId: wallet.id } : {};
}

/** Only a team's wallet belongs to no user, so a personal deployment never names a team to seal for. */
function teamIdOf(wallet: WalletInitialized): string | null {
  return wallet.userId === null ? wallet.organizationId : null;
}

/**
 * A 400 by default, so every caller that submitted the document keeps answering exactly as it did, while a
 * caller that submitted none can catch this and answer for the console instead. `name` must stay unset:
 * the error handler echoes it into the response body, so assigning it would change a shipped 400.
 */
class UnstorableSdlError extends HTTPException {
  readonly refusal: StoredSdlRefusal;

  constructor(refusal: StoredSdlRefusal, message: string) {
    super(400, { message });
    this.refusal = refusal;
  }
}

/** Lowest precedence first: what the deployment carried in, then what the request supplied, then what the document gave up. */
function prunedOverlayOf(sets: { carried: SdlSecrets; supplied: SdlSecrets; derived: SdlSecrets }, referenced: ReadonlySet<string>): SdlSecrets {
  const overlaid: SdlSecrets = { ...sets.carried, ...sets.supplied, ...sets.derived };

  return Object.fromEntries(Object.entries(overlaid).filter(([name]) => referenced.has(name)));
}

/** Carries no secret and no resolved manifest, so a job payload can hold it, and names the wallet when it belongs to an organization rather than a user. */
export type SavedPatch = { userId: string; dseq: string; manifestVersion: string; walletId?: number; changes?: DeploymentChanges };

/** `assertMayStillSign` runs only once the chain shows another version, so an update an earlier attempt landed needs no signature to settle. */
export type SavedPatchApply = { assertMayStillSign?: () => Promise<void> };

/** Built by the request that saved the patch, so applying it there opens the stored token once rather than twice. */
type PreparedPatch = {
  actingUserId: string;
  wallet: WalletInitialized;
  dseq: string;
  resolved: ResolvedSdl;
  deployment: DeploymentResponse;
  assertMayStillSign?: () => Promise<void>;
};

type StoredDefinition = {
  sdl: string;
  name: string | null;
  sealedSecrets: string | null;
  manifestVersion?: string;
  runtimeLimitHours?: number;
  /** Absent for a deployment filed before organizations, whose row only its user reaches. */
  organizationId?: string;
};

type PatchWrite = {
  definition: Parameters<DeploymentSettingRepository["replaceDefinitionIfVersionMatches"]>[0];
  savedEvent: "DEPLOYMENT_PATCH_APPLIED" | "DEPLOYMENT_DEFINITION_REPLACED";
  /** Logged as they are beside `savedEvent`, so each kind of write keeps the fields its log queries already read. */
  counts: Record<string, number | boolean>;
  saved: SavedPatch;
  filedUserId: string;
  /** Absent for a deployment filed before organizations, whose row only its user reaches. */
  organizationId?: string;
  prepared: PreparedPatch;
};

function serviceNamesOf(...documents: SDLInput[]): string[] {
  return [...new Set(documents.flatMap(document => Object.keys(document.services ?? {})))];
}

function isRenameOnly(input: PatchDeploymentRequest["data"]): input is PatchDeploymentRequest["data"] & { name: string } {
  return input.name !== undefined && !assignsAnyServiceField(input.services) && !input.sealedSecrets && !input.secretEnv?.length;
}

@singleton()
export class DeploymentWriterService {
  private readonly logger: ReturnType<CreateLogger>;

  constructor(
    private readonly signerService: ManagedSignerService,
    private readonly rpcMessageService: RpcMessageService,
    private readonly sdlService: SdlService,
    private readonly billingConfig: BillingConfigService,
    private readonly providerService: ProviderService,
    private readonly deploymentReaderService: DeploymentReaderService,
    private readonly walletReaderService: WalletReaderService,
    private readonly staleDeploymentsCleaner: StaleManagedDeploymentsCleanerService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger,
    private readonly deploymentConfig: DeploymentConfigService,
    private readonly deploymentSettingRepository: DeploymentSettingRepository,
    private readonly txService: TxService,
    private readonly jobQueueService: JobQueueService,
    private readonly sdlSecretsService: SdlSecretsService,
    private readonly sdlSecretsDerivationService: SdlSecretsDerivationService,
    private readonly sdlPatchService: SdlPatchService,
    private readonly sdlReferenceService: SdlReferenceService,
    private readonly sdlSecretsInheritanceService: SdlSecretsInheritanceService,
    private readonly probeJobService: TrialWorkloadProbeJobService,
    private readonly leaseGpuDetectionJobService: LeaseGpuDetectionJobService,
    private readonly activityService: ActivityService,
    private readonly deploymentProjectService: DeploymentProjectService,
    private readonly deploymentOrganizationActivityService: DeploymentOrganizationActivityService,
    private readonly depositLedger: DeploymentDepositLedgerService,
    private readonly deploymentHttpService: DeploymentHttpService,
    private readonly chainErrorService: ChainErrorService,
    private readonly deploymentPresenceService: DeploymentPresenceService,
    private readonly userGpuBidCheckService: UserGpuBidCheckService,
    private readonly userRepository: UserRepository,
    private readonly featureFlagsService: FeatureFlagsService,
    private readonly marketplaceTemplateService: MarketplaceTemplateService,
    private readonly templateUsageService: TemplateUsageService
  ) {
    this.logger = createLogger({ context: DeploymentWriterService.name });
  }

  public async create(input: CreateDeploymentInput & CreateDeploymentRequester): Promise<CreateDeploymentResponse["data"]> {
    const { accepted, manifest, organizationId } = await this.acceptCreate(input);
    const signTx = await this.#createOnChainRecordingOutcome(accepted, organizationId);
    if (input.recordGpuBids) await this.userGpuBidCheckService.scheduleFor(accepted);

    return { dseq: accepted.dseq, manifest, signTx };
  }

  /** Refusals answer before anything is recorded; a create that passes them is queued in the same transaction as its pending activity and a later check on it, so the activity settles even if the create job is lost. */
  public async createInBackground(input: CreateDeploymentInput & CreateDeploymentRequester): Promise<CreateDeploymentAcceptedResponse["data"]> {
    const { accepted, manifest, organizationId } = await this.acceptCreate(input);

    const activityId = await this.txService.transaction(async () => {
      const activityId = randomUUID();
      const jobId = await this.jobQueueService.enqueue(
        new CreateDeployment({ ...accepted, activityId, recordGpuBids: input.recordGpuBids, ...(input.autoLease && { autoLease: true }) }),
        {
          singletonKey: createDeploymentKeyFor(accepted),
          ...CREATE_DEPLOYMENT_RETRY_OPTIONS
        }
      );
      if (!jobId) throw createError(409, "This deployment is already being created");

      await this.activityService.open({ id: activityId, ...creatingActivityOf(accepted), organizationId });
      await this.jobQueueService.enqueue(
        new ReconcileDeploymentCreate({ ...accepted, activityId, createJobId: jobId }),
        reconcileDeploymentCreateOptionsFor(activityId, new Date())
      );
      return activityId;
    });

    return { dseq: accepted.dseq, manifest, activityId, ...(input.autoLease && { autoLease: true }) };
  }

  /** The outcome of a create that passed every refusal is recorded either way, so the feed holds the creates made from any client. */
  async #createOnChainRecordingOutcome(accepted: AcceptedDeploymentCreate, organizationId: string | null): Promise<CreateDeploymentTx> {
    let tx: CreateDeploymentTx;

    try {
      tx = await this.createOnChain(accepted);
    } catch (error) {
      await this.#recordFailedCreate(accepted, organizationId, error);
      throw error;
    }

    await this.activityService.record({ ...createdActivityOf(accepted), organizationId });

    return tx;
  }

  /** An undecided create opens its pending activity with a later check in one transaction, so it settles once its outcome is known; as with `record`, failing to write either is only logged. */
  async #recordFailedCreate(accepted: AcceptedDeploymentCreate, organizationId: string | null, error: unknown): Promise<void> {
    const activity = { ...failedCreateActivityOf(accepted, error), organizationId };
    if (activity.status !== "pending") return await this.activityService.record(activity);

    try {
      await this.txService.transaction(async () => {
        const activityId = randomUUID();
        await this.activityService.open({ id: activityId, ...activity });
        await this.jobQueueService.enqueue(
          new ReconcileDeploymentCreate({ ...accepted, activityId }),
          reconcileDeploymentCreateOptionsFor(activityId, new Date())
        );
      });
    } catch (recordError) {
      this.logger.error({ event: "UNDECIDED_CREATE_RECORD_FAILED", userId: accepted.userId, dseq: accepted.dseq, error: recordError });
    }
  }

  /** The dseq is minted once everything that can refuse the submitted document has run, because the token written below names it and a client sealing beforehand cannot; a refusal that needs the resolved document (a sealed registry password below the schema's minimum, say) can only come after it, and spends a dseq nothing is written under. */
  public async acceptCreate(
    input: CreateDeploymentInput & { userId: string }
  ): Promise<{ accepted: AcceptedDeploymentCreate; manifest: string; organizationId: string | null }> {
    /** SDL for storage ONLY, and the values taken out of it. Never stands in for the submitted document anywhere a hash is taken. */
    const { sdl, storedDocument, derived } = this.#storedSdlOf(input.sdl, sealedEnvOf(input));

    const templateVersionId = await this.#deployableTemplateVersionIdOf(input);
    const projectId = await this.deploymentProjectService.resolveFilingProject(input.projectId);
    const wallet = await this.walletReaderService.getWalletByUserId(input.userId);
    const inherited = await this.#inheritedSecretsOf(input, wallet);
    const supplied = await this.#receiveSecrets(input, inherited);
    const stored = this.#storedSecretsOf({ inherited, supplied, derived }, storedDocument);

    const dseq = Date.now().toString();
    const resolved = await this.#resolveDeployableSdl(input.sdl, {
      secrets: { ...inherited, ...supplied },
      isTrialing: !!wallet.isTrialing
    });
    const { manifestVersion, manifest } = resolved;
    const unresolvedManifest = await this.#unresolvedManifestOf(input.sdl);
    const message = this.#createDeploymentMessageOf(wallet, dseq, resolved);

    if (wallet.isTrialing) {
      await this.reclaimTrialOrphanedDeployments(wallet);
    }

    await this.#assertCreateFundable(input.userId, wallet, message, projectId);

    const sealedSecrets = await this.sdlSecretsService.sealForStorage({ userId: input.userId, teamId: teamIdOf(wallet), dseq, secrets: stored });

    await this.recordDefinitionWithCompensation({
      userId: input.userId,
      owner: wallet.address,
      dseq,
      sdl,
      manifestVersion,
      sealedSecrets,
      runtimeLimitHours: input.runtimeLimitHours,
      name: input.name ?? deriveDeploymentName(manifest.groups),
      projectId,
      templateId: input.templateId,
      templateVersionId
    });
    await this.#markOnboarded(input.userId);

    return {
      accepted: { userId: input.userId, walletId: wallet.id, dseq, message: encodeCreateDeploymentMessage(message.value) },
      manifest: unresolvedManifest,
      organizationId: wallet.organizationId
    };
  }

  /** Raises the balance and budget refusals a create of this secret-free document would meet, without recording or closing anything, for a caller that queues the create for later; a trial holding orphans the create would reclaim first is left to the create. */
  public async assertCanFundCreate(input: { userId: string; sdl: string; projectId?: string }): Promise<void> {
    const projectId = await this.deploymentProjectService.resolveFilingProject(input.projectId);
    const wallet = await this.walletReaderService.getWalletByUserId(input.userId);
    const resolved = await this.#resolveDeployableSdl(input.sdl, { isTrialing: !!wallet.isTrialing });

    if (wallet.isTrialing && (await this.#mayHoldTrialOrphans(wallet))) return;

    await this.#assertCreateFundable(input.userId, wallet, this.#createDeploymentMessageOf(wallet, Date.now().toString(), resolved), projectId);
  }

  #createDeploymentMessageOf(wallet: WalletInitialized, dseq: string, { manifest, manifestVersion }: ResolvedSdl) {
    return this.rpcMessageService.getCreateDeploymentMsg({
      owner: wallet.address,
      dseq,
      groups: manifest.groupSpecs,
      denom: this.billingConfig.get("DEPLOYMENT_GRANT_DENOM"),
      amount: denomToUdenom(this.deploymentConfig.get("DEPLOYMENT_DEFAULT_DEPOSIT")),
      hash: manifestVersion,
      reclamation: manifest.reclamation
    });
  }

  /** A failed lookup counts as orphans found, because the create's own reclaim is best-effort and goes ahead regardless. */
  async #mayHoldTrialOrphans(wallet: WalletInitialized): Promise<boolean> {
    try {
      return await this.staleDeploymentsCleaner.hasAbandonedForWallet(wallet, TRIAL_ORPHAN_MAX_LIVE_BLOCKS);
    } catch (error) {
      this.logger.warn({ event: "TRIAL_ORPHAN_LOOKUP_FAILED", address: wallet.address, error });
      return true;
    }
  }

  async #assertCreateFundable(userId: string, wallet: WalletInitialized, message: CreateDeploymentMsg, projectId: string | undefined): Promise<void> {
    await this.signerService.assertCanBroadcast(userId, [message]);
    await this.depositLedger.assertWithinBudgets(wallet.id, [message], { filingProjectId: projectId });
  }

  async #deployableTemplateVersionIdOf(input: Pick<CreateDeploymentInput, "templateId" | "templateVersionId"> & { userId: string }) {
    if (!input.templateVersionId || !this.featureFlagsService.isEnabled(FeatureFlags.TEMPLATE_MARKETPLACE, { userId: input.userId })) return undefined;
    if (input.templateId) throw createError(400, "Name either templateId or templateVersionId, not both");

    const { versionId } = await this.marketplaceTemplateService.findDeployableVersion(input.templateVersionId);

    return versionId;
  }

  /** A user whose first create was accepted is past onboarding, and a failure to say so never costs them the create. */
  async #markOnboarded(userId: string): Promise<void> {
    try {
      await this.userRepository.markOnboarded(userId);
    } catch (error) {
      this.logger.error({ event: "MARK_ONBOARDED_FAILED", userId, error });
    }
  }

  /** A retry reads the chain before sending anything, because an attempt that never heard back may already have created the deployment. */
  public async createOnChain(
    accepted: AcceptedDeploymentCreate,
    { retry = false, assertMayStillSign }: CreateOnChainOptions = {}
  ): Promise<CreateDeploymentTx> {
    const key = { userId: accepted.userId, dseq: accepted.dseq };
    const message = decodeCreateDeploymentMessage(accepted.message);
    const wallet = await this.walletReaderService.getWalletById(accepted.walletId);
    this.#assertCreatesAccepted(accepted, wallet, message);
    const definition = await this.#findAcceptedDefinition(accepted, wallet);

    if (retry && (await this.#isCreatedAsRecorded(message, definition.manifestVersion))) {
      return await this.#adoptCreated(accepted, wallet, message, definition);
    }

    await this.#assertCompensationStillWaiting(key);
    await assertMayStillSign?.();
    await this.deploymentSettingRepository.recordCreateAttempt(definition.id);

    let tx: CreateDeploymentTx;

    try {
      tx = await this.signerService.executeDecodedTxByUserWallet(wallet, [message], filingOf(accepted, definition));
    } catch (error) {
      if (await this.#wasCreatedEarlier(error, message, definition.manifestVersion)) return await this.#adoptCreated(accepted, wallet, message, definition);
      throw error;
    }

    await this.#settleCreated(accepted, wallet, definition);

    return tx;
  }

  async #settleCreated(accepted: AcceptedDeploymentCreate, wallet: WalletInitialized, definition: DeploymentSettingsOutput): Promise<void> {
    await this.retireCompensation({ userId: accepted.userId, dseq: accepted.dseq });
    await this.deploymentOrganizationActivityService.recordCreated({ wallet, dseq: accepted.dseq }, accepted.userId);
    await this.templateUsageService.recordDeployed(definition, wallet);
  }

  /** Answers only once the chain can, for a create nothing is still sending: a deployment at the recorded version is adopted, an absence is believed only past the last create sent, and anything between throws for a retry. */
  public async reconcileCreate(accepted: AcceptedDeploymentCreate): Promise<boolean> {
    const message = decodeCreateDeploymentMessage(accepted.message);
    const wallet = await this.walletReaderService.getWalletById(accepted.walletId);
    this.#assertCreatesAccepted(accepted, wallet, message);
    const setting = await this.deploymentSettingRepository.findOneOfWallet(wallet, accepted.dseq);

    if (setting?.userId !== accepted.userId) return false;

    if (await this.#isCreatedAsRecorded(message, setting.manifestVersion)) {
      await this.#adoptCreated(accepted, wallet, message, setting);
      return true;
    }

    if (await this.deploymentPresenceService.isOnChain({ owner: wallet.address, dseq: accepted.dseq, recordedAt: lastCreateAttemptOf(setting) })) {
      throw new Error(`Deployment ${accepted.dseq} is on chain but could not be read at the version its create recorded`);
    }

    return false;
  }

  /** A message creating another deployment than the accepted one, or under another owner than the signing wallet, would sign or adopt a deployment nothing recorded for this wallet. */
  #assertCreatesAccepted(accepted: AcceptedDeploymentCreate, wallet: WalletInitialized, { value }: CreateDeploymentMessage): void {
    if (value.id?.owner !== wallet.address || value.id.dseq.toString() !== accepted.dseq) {
      this.logger.warn({ event: "DEPLOYMENT_CREATE_MESSAGE_MISMATCH", walletId: wallet.id, dseq: accepted.dseq });
      throw createError(403, "The create message does not match the deployment accepted for this wallet", { errorCode: MESSAGE_SIGNER_MISMATCH_ERROR_CODE });
    }
  }

  /** The compensation deletes the record of a create that never reached the chain, which leaves this request nothing to create; only the record the member filed for this wallet counts. */
  async #findAcceptedDefinition(accepted: AcceptedDeploymentCreate, wallet: WalletInitialized): Promise<DeploymentSettingsOutput> {
    const setting = await this.deploymentSettingRepository.findOneOfWallet(wallet, accepted.dseq);

    if (setting?.userId !== accepted.userId) {
      throw this.#rejectExpiredCreate({ userId: accepted.userId, dseq: accepted.dseq });
    }

    return setting;
  }

  /** A broadcast the compensation could overtake, or one with no compensation left to undo it, would leave a deployment or a record that nothing accounts for. */
  async #assertCompensationStillWaiting(key: { userId: string; dseq: string }): Promise<void> {
    if (!(await this.compensationIsStillWaiting(unbackedDeploymentSettingKeyFor(key)))) {
      throw this.#rejectExpiredCreate(key);
    }
  }

  #rejectExpiredCreate(key: { userId: string; dseq: string }) {
    this.logger.warn({ event: "DEPLOYMENT_CREATE_EXPIRED", ...key });

    return createError(409, "This deployment request expired before it reached the chain. Create the deployment again.", {
      errorCode: CREATE_EXPIRED_ERROR_CODE
    });
  }

  /** Only a deployment at the version this request recorded is the one it created, so a dseq another create holds is never taken over. */
  async #isCreatedAsRecorded({ value }: CreateDeploymentMessage, manifestVersion: string | null): Promise<boolean> {
    const { owner, dseq } = value.id!;
    const response = await this.deploymentHttpService.findByOwnerAndDseq(owner, dseq.toString());

    return !("code" in response) && response.deployment.hash === manifestVersion;
  }

  /** The chain refuses a second create under the same owner and dseq, which is what a create an earlier attempt landed gets back when sent again. */
  async #wasCreatedEarlier(error: unknown, message: CreateDeploymentMessage, manifestVersion: string | null): Promise<boolean> {
    if (!this.chainErrorService.isDeploymentExistsError(error)) return false;

    return await this.#isCreatedAsRecorded(message, manifestVersion).catch(() => false);
  }

  /** An earlier attempt created the deployment without hearing back, so there is no transaction of this attempt's own to report. */
  async #adoptCreated(
    accepted: AcceptedDeploymentCreate,
    wallet: WalletInitialized,
    message: CreateDeploymentMessage,
    definition: DeploymentSettingsOutput
  ): Promise<CreateDeploymentTx> {
    this.logger.info({ event: "DEPLOYMENT_CREATE_ADOPTED", userId: accepted.userId, walletId: wallet.id, dseq: accepted.dseq });

    await this.signerService.followUpLandedTx(wallet, [message], filingOf(accepted, definition));
    await this.#settleCreated(accepted, wallet, definition);

    return { code: COSMOS_TX_CODE_OK, hash: "", transactionHash: "", rawLog: "" };
  }

  /** The record and its compensation must land in one transaction: a record written without one is unreachable by anything in the codebase. */
  private async recordDefinitionWithCompensation(input: {
    userId: string;
    owner: string;
    dseq: string;
    sdl: string;
    manifestVersion: Uint8Array;
    sealedSecrets: string | null;
    runtimeLimitHours?: number;
    name?: string;
    projectId?: string;
    templateId?: string;
    templateVersionId?: string;
  }): Promise<void> {
    const { owner, ...definition } = input;

    const singletonKey = unbackedDeploymentSettingKeyFor(input);

    await this.txService.transaction(async () => {
      if (input.projectId) await this.deploymentProjectService.holdFilingProject(input.projectId);

      const deploymentSettingId = await this.recordDefinition(definition);

      const compensationId = await this.jobQueueService.enqueue(new DeleteUnbackedDeploymentSetting({ deploymentSettingId, owner, dseq: input.dseq }), {
        singletonKey,
        startAfter: addMinutes(new Date(), this.deploymentConfig.get("UNBACKED_DEPLOYMENT_SETTING_GRACE_IN_MIN")).toISOString(),
        ...unbackedDeploymentSettingRetryOptions(this.deploymentConfig)
      });

      if (compensationId) return;

      if (!(await this.compensationIsStillWaiting(singletonKey))) {
        throw new Error(`Refusing to record deployment setting ${deploymentSettingId} without a compensation: the queue accepted no job`);
      }

      this.logger.info({ event: "UNBACKED_DEPLOYMENT_SETTING_COMPENSATION_ALREADY_WAITING", deploymentSettingId, owner, dseq: input.dseq });
    });
  }

  /** A retry inherits the compensation its failed predecessor left only while that job cannot run before the signer gives up: one that judges the row first finds no deployment and deletes it, and `cancelCreatedBy` cannot call off a job a worker holds. */
  private async compensationIsStillWaiting(singletonKey: string): Promise<boolean> {
    return await this.jobQueueService.hasWaitingSingleton({
      name: DeleteUnbackedDeploymentSetting[JOB_NAME],
      singletonKey,
      notDueBefore: new Date(Date.now() + this.billingConfig.get("TX_SIGNER_REQUEST_TIMEOUT_MS"))
    });
  }

  /** A failure must stay logged rather than raised: the create already succeeded, and an uncancelled compensation still asks the chain before deleting. */
  private async retireCompensation(key: { userId: string; dseq: string }): Promise<void> {
    try {
      await this.jobQueueService.cancelCreatedBy({
        name: DeleteUnbackedDeploymentSetting[JOB_NAME],
        singletonKey: unbackedDeploymentSettingKeyFor(key)
      });
    } catch (error) {
      this.logger.warn({ event: "UNBACKED_DEPLOYMENT_SETTING_COMPENSATION_CANCEL_FAILED", ...key, error });
    }
  }

  private async recordDefinition(input: {
    userId: string;
    dseq: string;
    sdl: string;
    manifestVersion: Uint8Array;
    /** Stated rather than optional, so a definition write cannot leave the previous create's token beside an SDL that no longer references the names in it. */
    sealedSecrets: string | null;
    runtimeLimitHours?: number;
    name?: string;
    projectId?: string;
    templateId?: string;
    templateVersionId?: string;
  }): Promise<string> {
    const { manifestVersion, ...rest } = input;
    const { sdl, sealedSecrets, ...loggable } = rest;

    return await this.#reportingPersistenceFailure({ ...loggable, hasSealedSecrets: !!sealedSecrets }, () =>
      this.deploymentSettingRepository.upsertDefinition({ ...rest, manifestVersion: Buffer.from(manifestVersion).toString("base64") })
    );
  }

  async #reportingPersistenceFailure<T>(context: { userId: string; dseq: string; hasSealedSecrets: boolean }, write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      this.logger.error({ event: "DEPLOYMENT_DEFINITION_PERSISTENCE_FAILED", ...context, error });
      throw error;
    }
  }

  /** `dseq` is a log field only, so a create can run this before minting one and still say which request it refused. */
  #storedSdlOf(submittedSdl: string, sealedEnv: SealedEnv, dseq?: string): { sdl: string; storedDocument: SDLInput; derived: SdlSecrets } {
    const parsed = this.#parseSubmitted(submittedSdl, dseq);
    const derived = this.#takeValuesOutOf(parsed.document, { sealedEnv });

    return { sdl: this.#serializeSubmitted(parsed, dseq), storedDocument: parsed.document, derived };
  }

  #parseSubmitted(submittedSdl: string, dseq?: string): StorableSdl {
    const parsed = parseSdlForStorage(submittedSdl);

    if (parsed.document === null) {
      throw this.#rejectUnstorableSdl("unparseable", { dseq, length: submittedSdl.length, at: parsed.at });
    }

    if (exceedsSubmittableLength(submittedSdl, parsed.document)) {
      throw this.#rejectUnstorableSdl("expands-too-large", { dseq, length: submittedSdl.length });
    }

    return parsed;
  }

  #serializeSubmitted(parsed: StorableSdl, dseq?: string): string {
    const { sdl, length } = sdlForStorage(parsed, SDL_MAX_LENGTH);

    if (sdl === null) {
      throw this.#rejectUnstorableSdl("too-large", { dseq, length });
    }

    return sdl;
  }

  /** Runs before the document is measured, so that what the size guard bounds is exactly what gets stored. */
  #takeValuesOutOf(document: SDLInput, options: { sealedEnv: SealedEnv; onlyAt?: ReadonlySet<string> }): SdlSecrets {
    const [unsetVariable] = this.sdlSecretsDerivationService.unsetEnvVariablesOf(document, options);

    if (unsetVariable !== undefined) {
      const echoed = unsetVariable.slice(0, MAX_ECHOED_REFERENCE_LENGTH);

      throw createError(400, `"${echoed}" is listed in secretEnv, but the request sets no environment variable of that name`);
    }

    return this.sdlSecretsDerivationService.derive(document, options);
  }

  /** The one set of values the deployment's token carries, overlaid as inherited, then supplied, then derived, refusing only a supplied name the console also derived because both were chosen for this request. */
  #storedSecretsOf(sets: { inherited: SdlSecrets; supplied: SdlSecrets; derived: SdlSecrets }, storedDocument: SDLInput): SdlSecrets {
    const collisions = Object.keys(sets.derived).filter(name => Object.hasOwn(sets.supplied, name));

    if (collisions.length > 0) {
      const echoed = collisions[0].slice(0, MAX_ECHOED_REFERENCE_LENGTH);
      this.logger.warn({ event: "SDL_SECRETS_DERIVED_NAME_COLLIDED", name: echoed, collisionCount: collisions.length });

      throw createError(400, `"${echoed}" is a name the console derives for this deployment and cannot also be supplied for it`);
    }

    const referenced = this.#referencedNamesOf(storedDocument);
    this.#assertCarriedSetIsStorable(sets, referenced);

    return prunedOverlayOf({ carried: sets.inherited, supplied: sets.supplied, derived: sets.derived }, referenced);
  }

  /** Bounds only what this deployment will actually keep from elsewhere, so neither a large source nor a stale inherited value a derived name displaces can refuse the redeploy. */
  #assertCarriedSetIsStorable(sets: { inherited: SdlSecrets; supplied: SdlSecrets; derived: SdlSecrets }, referenced: ReadonlySet<string>): void {
    const carried = prunedOverlayOf({ carried: sets.inherited, supplied: sets.supplied, derived: {} }, referenced);
    const kept = Object.fromEntries(Object.entries(carried).filter(([name]) => !Object.hasOwn(sets.derived, name)));

    this.sdlSecretsService.assertStorable(kept, "carried");
  }

  /** Refused before the dseq is minted, so a source that cannot be found or whose token will not open spends no dseq and leaves nothing recorded. */
  async #inheritedSecretsOf(input: { inheritSecretsFrom?: string }, wallet: UserWalletOutput): Promise<SdlSecrets> {
    if (!input.inheritSecretsFrom) return {};

    return await this.sdlSecretsInheritanceService.open({ wallet, dseq: input.inheritSecretsFrom });
  }

  /** Carries none of the document and attaches no parse error as a cause, because a `js-yaml` message quotes the line it failed on and the error handler logs the whole chain. */
  #rejectUnstorableSdl(refusal: StoredSdlRefusal, details: { dseq?: string; length: number; at?: StoredSdlPosition }) {
    const { at, ...loggable } = details;

    if (refusal === "unparseable") {
      this.logger.warn({ event: "DEPLOYMENT_SDL_UNPARSEABLE", ...loggable, line: at?.line, column: at?.column });

      return new UnstorableSdlError(refusal, at ? `SDL is not valid YAML: line ${at.line}, column ${at.column}` : "SDL is not valid YAML");
    }

    if (refusal === "expands-too-large") {
      this.logger.warn({ event: "DEPLOYMENT_SDL_EXPANDS_TOO_LARGE", ...loggable, maxLength: MAX_SUBMITTED_SDL_LENGTH });

      return new UnstorableSdlError(refusal, EXPANDED_SDL_TOO_LARGE_MESSAGE);
    }

    this.logger.warn({ event: "DEPLOYMENT_SDL_TOO_LARGE", ...loggable, maxLength: SDL_MAX_LENGTH });

    return new UnstorableSdlError(refusal, STORED_SDL_TOO_LARGE_MESSAGE);
  }

  /**
   * Reclaims escrow from a trial wallet's orphaned (open, lease-less) deployments before a new create, so a stranded
   * trial user whose earlier close failed can deploy again without waiting for the periodic cleanup job. It runs
   * before the signer's pre-flight so the freed deployment allowance is available when the balance check runs.
   * Best-effort: a cleanup failure never blocks the create, which then proceeds and may 402 exactly as it would today.
   * Age 0 also closes an actively-quoting lease-less deployment of the same trial user, acceptable since a trial
   * balance cannot fund two deployments at once — but only because every way the submitted document can be refused
   * has already been tried. Nothing that can reject the document may be added below this line.
   */
  private async reclaimTrialOrphanedDeployments(wallet: WalletInitialized): Promise<void> {
    try {
      await this.staleDeploymentsCleaner.cleanUpForWallet(wallet, TRIAL_ORPHAN_MAX_LIVE_BLOCKS);
    } catch (error) {
      this.logger.warn({ event: "TRIAL_ORPHAN_CLEANUP_FAILED", address: wallet.address, error });
    }
  }

  /** Refusals record nothing, a close another request beat this one to is that request's to record, and a background close already running keeps its entry, so one close is one entry. */
  public async closeByUserIdAndDseq(userId: string, dseq: string, { batchId }: { batchId?: string } = {}): Promise<boolean> {
    const wallet = await this.walletReaderService.getWalletByUserId(userId);
    const deployment = await this.deploymentReaderService.findByWalletAndDseqWithoutProviderStatus(wallet, dseq);
    if (deployment.deployment.state === "closed") return false;

    await this.signerService.assertCanBroadcast(userId, [this.#closeMessageFor(wallet, deployment)]);
    const backgroundClose = await this.jobQueueService.findPendingJobData(CloseDeployment, closeDeploymentKeyFor({ userId, dseq }));

    try {
      const closed = await this.#closeOpen(wallet, deployment, { actingUserId: userId });
      if (closed) await this.#recordClosed({ userId, owner: wallet.address, dseq, batchId }, wallet.organizationId, backgroundClose);
      return closed;
    } catch (error) {
      if (!backgroundClose) await this.#recordFailedClose({ userId, owner: wallet.address, dseq, batchId }, wallet.organizationId, error);
      throw error;
    }
  }

  /** The deployment is closed by now, so this close outranks a background close that already gave up on it, and as with `record` a failed write is only logged. */
  async #recordClosed(close: CloseKey, organizationId: string | null, backgroundClose?: CloseDeployment["data"]): Promise<void> {
    if (!backgroundClose) return await this.activityService.record({ ...closedActivityOf(close), organizationId });

    try {
      await this.activityService.settle(backgroundClose.activityId, closedActivityOf({ ...close, batchId: backgroundClose.batchId }), {
        from: ["pending", "failed"]
      });
    } catch (error) {
      this.logger.error({ event: "BACKGROUND_CLOSE_SETTLE_FAILED", userId: close.userId, dseq: close.dseq, activityId: backgroundClose.activityId, error });
    }
  }

  /** An undecided close opens its pending activity with a later check in one transaction, so it settles once its outcome is known; another close of the deployment already holding the entry settles it instead, and as with `record`, failing to write either is only logged. */
  async #recordFailedClose(close: CloseKey, organizationId: string | null, error: unknown): Promise<void> {
    const activity = { ...failedCloseActivityOf(close, error), organizationId };
    if (activity.status !== "pending") return await this.activityService.record(activity);

    try {
      await this.txService.transaction(async () => {
        const activityId = randomUUID();
        await this.activityService.open({ id: activityId, ...activity });
        await this.jobQueueService.enqueue(new ReconcileDeploymentClose({ ...close, activityId }), reconcileDeploymentCloseOptionsFor(activityId, new Date()));
      });
    } catch (recordError) {
      if (isDedupeKeyTaken(recordError)) return;
      this.logger.error({ event: "UNDECIDED_CLOSE_RECORD_FAILED", userId: close.userId, dseq: close.dseq, error: recordError });
    }
  }

  /** Refusals still answer on the request; a close that passes them is queued in the same transaction as its pending activity and a later check on it, so every queued close has an activity to settle and the activity settles even if the close job is lost. */
  public async closeInBackgroundByUserIdAndDseq(
    userId: string,
    dseq: string,
    { batchId }: { batchId?: string } = {}
  ): Promise<{ activityId: string } | undefined> {
    const wallet = await this.walletReaderService.getWalletByUserId(userId);
    const deployment = await this.deploymentReaderService.findByWalletAndDseqWithoutProviderStatus(wallet, dseq);
    if (deployment.deployment.state === "closed") return undefined;

    await this.signerService.assertCanBroadcast(userId, [this.#closeMessageFor(wallet, deployment)]);

    try {
      return await this.#queueClose(wallet, { userId, dseq, batchId });
    } catch (error) {
      if (!isDedupeKeyTaken(error)) throw error;
      return await this.#joinRecordedClose({ userId, owner: wallet.address, dseq });
    }
  }

  async #queueClose(wallet: WalletInitialized, { userId, dseq, batchId }: { userId: string; dseq: string; batchId?: string }): Promise<{ activityId: string }> {
    const owner = wallet.address;

    return await this.txService.transaction(async () => {
      const activityId = randomUUID();
      const jobId = await this.jobQueueService.enqueue(new CloseDeployment({ userId, dseq, activityId, batchId, ...organizationWalletOf(wallet) }), {
        singletonKey: closeDeploymentKeyFor({ userId, dseq }),
        ...CLOSE_DEPLOYMENT_RETRY_OPTIONS
      });
      if (!jobId) return { activityId: await this.#closeInFlight(userId, dseq) };

      await this.activityService.open({ id: activityId, ...pendingCloseActivityOf({ userId, owner, dseq, batchId }), organizationId: wallet.organizationId });
      await this.jobQueueService.enqueue(
        new ReconcileDeploymentClose({ userId, owner, dseq, activityId, batchId, closeJobId: jobId }),
        reconcileDeploymentCloseOptionsFor(activityId, new Date())
      );
      return { activityId };
    });
  }

  async #closeInFlight(userId: string, dseq: string): Promise<string> {
    const inFlight = await this.jobQueueService.findPendingJobData(CloseDeployment, closeDeploymentKeyFor({ userId, dseq }));
    if (!inFlight) throw createError(409, "This deployment is already being closed");

    return inFlight.activityId;
  }

  /** Another close of the deployment, the user's own or one Console made, already holds its entry: one still pending is followed like a close in flight, and one that succeeded answers as a deployment already closed. */
  async #joinRecordedClose({ userId, owner, dseq }: { userId: string; owner: string; dseq: string }): Promise<{ activityId: string } | undefined> {
    const recorded = await this.activityService.findByDedupeKey(userId, deploymentCloseDedupeKeyOf({ owner, dseq }));
    if (!recorded) throw createError(409, "This deployment is already being closed");

    return recorded.status === "pending" ? { activityId: recorded.id } : undefined;
  }

  /**
   * Idempotent close: an already-`closed` deployment is a no-op. The state read is a check→broadcast window, so a
   * concurrent close (a user cancel racing the cleanup cron, or two overlapping cleanup runs) can settle it between
   * the read and the broadcast; the losing tx then fails on an already-closed deployment. Re-read once on failure and
   * treat a now-closed deployment as success, otherwise surface the original error. Returns false when the
   * deployment was already closed, so a caller can tell a close it performed from one that had already happened.
   */
  public async close(wallet: WalletInitialized, dseq: string, request: CloseRequest): Promise<boolean> {
    const deployment = await this.deploymentReaderService.findByWalletAndDseqWithoutProviderStatus(wallet, dseq);
    if (deployment.deployment.state === "closed") return false;
    if ("actingUserId" in request) await request.assertMayStillSign?.();
    return await this.#closeOpen(wallet, deployment, request);
  }

  #closeMessageFor(wallet: WalletInitialized, deployment: DeploymentResponse) {
    return this.rpcMessageService.getCloseDeploymentMsg(wallet.address, deployment.deployment.id.dseq);
  }

  async #closeOpen(wallet: WalletInitialized, deployment: DeploymentResponse, request: CloseRequest): Promise<boolean> {
    const dseq = deployment.deployment.id.dseq;
    const message = this.#closeMessageFor(wallet, deployment);
    try {
      await this.signerService.executeDecodedTxByUserWallet(
        wallet,
        [message],
        "reason" in request ? { consoleClose: request } : { actingUserId: request.actingUserId }
      );
    } catch (error) {
      const latest = await this.deploymentReaderService.findByWalletAndDseqWithoutProviderStatus(wallet, dseq).catch(() => deployment);
      if (latest.deployment.state === "closed") return false;
      throw error;
    }
    return true;
  }

  /**
   * An update resubmits the whole SDL, so what it stores replaces the definition wholesale — the token
   * included, rather than left to survive from the create the way it did before this could write one.
   * Sealing for storage runs after everything that can still refuse the request. A seal the request
   * carries is opened before that, as on create, because its values resolve the references a 400 is decided on.
   */
  public async updateByUserIdAndDseq(userId: string, dseq: string, input: UpdateDeploymentRequest["data"]): Promise<DeploymentResponse> {
    this.logger.warn({ event: "DEPRECATED_UPDATE_DEPLOYMENT_ENDPOINT_USED", userId, dseq });

    const wallet = await this.walletReaderService.getWalletByUserId(userId);
    const filedUserId = await this.signerService.filedUserIdOf(wallet, userId, dseq);
    const { sdl, storedDocument, derived } = this.#storedSdlOf(input.sdl, sealedEnvOf(input), dseq);
    const supplied = input.sealedSecrets ? await this.#receiveSecrets(input, {}) : {};
    const stored = this.#storedSecretsOf({ inherited: {}, supplied, derived }, storedDocument);

    const { manifestVersion, manifest } = await this.#resolveDeployableSdl(input.sdl, { secrets: supplied, isTrialing: !!wallet.isTrialing });
    const { deployment, groupSpecs } = await this.deploymentReaderService.findWithGroupSpecsByWalletAndDseq(wallet, dseq);
    this.#assertResourcesUnchanged(manifest.groupSpecs, groupSpecs);
    const sealedSecrets = await this.sdlSecretsService.sealForStorage({ userId: filedUserId, teamId: teamIdOf(wallet), dseq, secrets: stored });

    await this.recordDefinition({ userId: filedUserId, dseq, sdl, manifestVersion, sealedSecrets, name: input.name });

    await this.ensureDeploymentIsUpToDate({ userId, wallet }, dseq, manifestVersion, deployment);
    const auth = { walletId: wallet.id };
    await this.sendManifestToProviders({ auth, dseq, manifest: manifestToSortedJSON(manifest.groups), leases: deployment.leases });
    await this.restartTrialWorkloadProbe(wallet, dseq);
    await this.restartLeaseGpuDetection(wallet, dseq);

    return await this.deploymentReaderService.findByWalletAndDseq(wallet, dseq);
  }

  /**
   * Patches the SDL the console stored rather than one a client resubmits, refusing everything it can
   * before the single write so a refusal leaves the row untouched. The ability is passed in rather than
   * read from request state, because this service is a singleton.
   *
   * A patch is read-modify-write, so a caller naming no version is still guarded on the version this call
   * read: without that, two concurrent unguarded patches would each build on the same document and the
   * later one would silently discard the earlier. A row recording no version yet cannot be guarded on one.
   */
  public async patchByUserIdAndDseq(
    userId: string,
    dseq: string,
    input: PatchDeploymentRequest["data"],
    ability: AnyAbility
  ): Promise<PatchDeploymentResponse["data"]> {
    if (isRenameOnly(input)) {
      return await this.#renameByUserIdAndDseq(userId, dseq, input.name, ability);
    }

    return await this.#saveAndApply(await this.#preparePatch(userId, dseq, input, ability), ability);
  }

  /** Guarded and applied exactly as a patch is, so the two cannot drift; only the document comes from the request rather than from the stored one. */
  public async replaceDefinitionByUserIdAndDseq(
    userId: string,
    dseq: string,
    input: ReplaceDeploymentDefinitionInput,
    ability: AnyAbility
  ): Promise<ReplaceDeploymentDefinitionResponse["data"]> {
    return await this.#saveAndApply(await this.#prepareReplace(userId, dseq, input, ability), ability);
  }

  public async replaceDefinitionInBackgroundByUserIdAndDseq(
    userId: string,
    dseq: string,
    input: ReplaceDeploymentDefinitionInput,
    ability: AnyAbility
  ): Promise<ReplaceDeploymentDefinitionAcceptedResponse["data"]> {
    return await this.#saveForBackgroundApply(await this.#prepareReplace(userId, dseq, input, ability), ability);
  }

  async #saveAndApply(write: PatchWrite, ability: AnyAbility): Promise<ReplaceDeploymentDefinitionResponse["data"]> {
    const { name } = await this.#savePatch(write, ability);
    await this.#recordTeamUpdate(write);

    await this.#applyRecordingOutcome(write, ability);

    const updatedDeployment = await this.deploymentReaderService.findByWalletAndDseq(write.prepared.wallet, write.saved.dseq);

    return { ...updatedDeployment, name, manifestVersion: write.saved.manifestVersion };
  }

  /** Refusals and conflicts still answer on the request; the save commits with its pending activity, the job that applies it and a later check on it, so no saved patch is left without an apply or an activity without an outcome. */
  public async patchInBackgroundByUserIdAndDseq(
    userId: string,
    dseq: string,
    input: PatchDeploymentRequest["data"],
    ability: AnyAbility
  ): Promise<PatchDeploymentResponse["data"] | PatchDeploymentAcceptedResponse["data"]> {
    if (isRenameOnly(input)) {
      return await this.#renameByUserIdAndDseq(userId, dseq, input.name, ability);
    }

    return await this.#saveForBackgroundApply(await this.#preparePatch(userId, dseq, input, ability), ability);
  }

  async #saveForBackgroundApply(write: PatchWrite, ability: AnyAbility): Promise<PatchDeploymentAcceptedResponse["data"]> {
    const { userId, dseq } = write.saved;
    const accepted = await this.txService.transaction(async () => {
      await this.#savePatch(write, ability);
      const { saved, organizationId, prepared } = write;
      const activityId = randomUUID();
      await this.activityService.open({ id: activityId, ...pendingUpdateActivityOf(saved), organizationId: prepared.wallet.organizationId });
      const update = {
        userId,
        dseq,
        manifestVersion: saved.manifestVersion,
        walletId: prepared.wallet.id,
        organizationId,
        activityId,
        changes: saved.changes
      };
      const updateJobId = await this.jobQueueService.enqueue(new ApplyDeploymentUpdate(update), {
        singletonKey: applyDeploymentUpdateKeyFor(update),
        ...APPLY_DEPLOYMENT_UPDATE_RETRY_OPTIONS
      });

      if (!updateJobId) {
        throw new Error(`Refusing to save a patch of deployment ${dseq} without the job that applies it: the queue accepted no job`);
      }

      await this.jobQueueService.enqueue(
        new ReconcileDeploymentUpdate({
          userId,
          owner: prepared.wallet.address,
          dseq,
          manifestVersion: saved.manifestVersion,
          activityId,
          updateJobId,
          changes: saved.changes
        }),
        reconcileDeploymentUpdateOptionsFor(activityId, new Date())
      );

      return { activityId, manifestVersion: saved.manifestVersion };
    });
    await this.#recordTeamUpdate(write);

    return accepted;
  }

  /** Recorded once the save stands, whatever applying it ends in, because the definition every member reads has changed either way. */
  async #recordTeamUpdate({ saved, prepared }: PatchWrite): Promise<void> {
    await this.deploymentOrganizationActivityService.recordUpdated({ wallet: prepared.wallet, dseq: saved.dseq }, saved.userId, saved.changes);
  }

  /** A saved patch records one activity whatever its apply ends in, so the feed covers updates from every client; as with `record`, failing to write it is only logged. */
  async #applyRecordingOutcome({ saved, filedUserId, prepared }: PatchWrite, ability: AnyAbility): Promise<void> {
    try {
      if (await this.#findDefinitionSavedAs(saved, filedUserId, ability)) {
        await this.#applyPrepared(prepared);
      }
    } catch (error) {
      const { userId, dseq, manifestVersion, changes } = saved;
      await this.#recordFailedUpdate({ userId, owner: prepared.wallet.address, dseq, manifestVersion, changes }, prepared.wallet.organizationId, error);
      throw error;
    }

    await this.activityService.record({ ...updatedActivityOf(saved), organizationId: prepared.wallet.organizationId });
  }

  /** An undecided update opens its pending activity with a later check in one transaction, so it settles once its outcome is known; as with `record`, failing to write either is only logged. */
  async #recordFailedUpdate(
    update: { userId: string; owner: string; dseq: string; manifestVersion: string; changes?: DeploymentChanges },
    organizationId: string | null,
    error: unknown
  ): Promise<void> {
    const activity = { ...failedUpdateActivityOf(update, error), organizationId };
    if (activity.status !== "pending") return await this.activityService.record(activity);

    try {
      await this.txService.transaction(async () => {
        const activityId = randomUUID();
        await this.activityService.open({ id: activityId, ...activity });
        await this.jobQueueService.enqueue(
          new ReconcileDeploymentUpdate({ ...update, activityId }),
          reconcileDeploymentUpdateOptionsFor(activityId, new Date())
        );
      });
    } catch (recordError) {
      this.logger.error({ event: "UNDECIDED_UPDATE_RECORD_FAILED", userId: update.userId, dseq: update.dseq, error: recordError });
    }
  }

  /** Depends on no request state, because a background job runs it as the background user under the ability its handler declares. */
  public async applySavedPatch(saved: SavedPatch, ability: AnyAbility, { assertMayStillSign }: SavedPatchApply = {}): Promise<void> {
    const wallet =
      saved.walletId === undefined
        ? await this.walletReaderService.getWalletByUserId(saved.userId)
        : await this.walletReaderService.getWalletById(saved.walletId);
    const filedUserId = await this.signerService.filedUserIdOf(wallet, saved.userId, saved.dseq);
    const definition = await this.#findDefinitionSavedAs(saved, filedUserId, ability);
    if (!definition) return;

    const prepared = await this.#prepareSavedDefinition({ saved, wallet, filedUserId }, definition);
    await this.#applyPrepared({ ...prepared, assertMayStillSign });
  }

  /** Every check that can refuse the patch, and the key-service calls, run here so a background patch can commit its single write with the job that applies it. */
  async #preparePatch(userId: string, dseq: string, input: PatchDeploymentRequest["data"], ability: AnyAbility): Promise<PatchWrite> {
    const wallet = await this.walletReaderService.getWalletByUserId(userId);
    const filedUserId = await this.signerService.filedUserIdOf(wallet, userId, dseq);
    const stored = await this.#findStoredDefinition({ userId: filedUserId, dseq }, ability, NOT_PATCHABLE_MESSAGE);
    const parsed = this.#parseStored(stored.sdl, { userId, dseq });
    const document = parsed.document;
    const servicesBefore = structuredClone(document.services);

    const written = this.sdlPatchService.apply(document, input.services ?? {});
    const changes = deploymentChangesOf({
      name: { from: stored.name, to: input.name },
      services: { before: servicesBefore, after: document.services, patched: Object.keys(input.services ?? {}) }
    });
    const derived = this.#takeValuesOutOf(document, { sealedEnv: sealedEnvOf(input), onlyAt: written });
    const patchedSdl = this.#serialize(parsed, { userId, dseq });

    const [supplied, held] = await Promise.all([
      input.sealedSecrets ? this.sdlSecretsService.receiveForMerge({ rawSdl: stored.sdl, sealedSecrets: input.sealedSecrets }) : {},
      stored.sealedSecrets
        ? this.sdlSecretsService.openStored({ userId: filedUserId, organizationId: stored.organizationId ?? null, dseq, sealedSecrets: stored.sealedSecrets })
        : {}
    ]);
    const merged = this.#mergeAndPrune({ held, supplied, derived }, document);

    const { manifestVersion, manifest } = await this.#resolveDeployableSdl(patchedSdl, { secrets: merged, isTrialing: !!wallet.isTrialing });
    const { deployment, groupSpecs } = await this.deploymentReaderService.findWithGroupSpecsByWalletAndDseq(wallet, dseq);
    this.#assertResourcesUnchanged(manifest.groupSpecs, groupSpecs);

    const recordedVersion = Buffer.from(manifestVersion).toString("base64");
    const sealedSecrets = await this.sdlSecretsService.sealForStorage({ userId: filedUserId, teamId: teamIdOf(wallet), dseq, secrets: merged });

    return {
      definition: {
        userId: filedUserId,
        dseq,
        sdl: patchedSdl,
        manifestVersion: recordedVersion,
        sealedSecrets,
        name: input.name,
        expectedManifestVersion: input.ifManifestVersion ?? stored.manifestVersion
      },
      savedEvent: "DEPLOYMENT_PATCH_APPLIED",
      counts: {
        patchedServiceCount: Object.keys(input.services ?? {}).length,
        secretCount: Object.keys(merged).length,
        guarded: input.ifManifestVersion !== undefined
      },
      saved: { userId, dseq, manifestVersion: recordedVersion, ...organizationWalletOf(wallet), ...(changes ? { changes } : {}) },
      filedUserId,
      organizationId: stored.organizationId,
      prepared: { actingUserId: userId, wallet, dseq, resolved: { manifestVersion, manifest }, deployment }
    };
  }

  /** Every check that can refuse the replacement runs here, as for a patch, so a refusal leaves the row untouched. */
  async #prepareReplace(userId: string, dseq: string, input: ReplaceDeploymentDefinitionInput, ability: AnyAbility): Promise<PatchWrite> {
    const wallet = await this.walletReaderService.getWalletByUserId(userId);
    const filedUserId = await this.signerService.filedUserIdOf(wallet, userId, dseq);
    const stored = await this.#findStoredDefinition({ userId: filedUserId, dseq }, ability, NOT_REPLACEABLE_MESSAGE);
    const storedDocument = this.#parseStored(stored.sdl, { userId, dseq }).document;
    const submitted = this.#parseSubmitted(input.sdl, dseq);
    const document = submitted.document;

    const changes = deploymentChangesOf({
      name: { from: stored.name, to: input.name },
      services: { before: storedDocument.services, after: document.services, patched: serviceNamesOf(storedDocument, document) }
    });
    const onlyAt = this.sdlSecretsDerivationService.positionsToDeriveOnReplace({ document, storedDocument, secretEnv: input.secretEnv });
    const derived = this.#takeValuesOutOf(document, { sealedEnv: sealedEnvOf(input), onlyAt });
    const sdl = this.#serializeSubmitted(submitted, dseq);

    const secretsRequest = this.#secretsRequestOf(input);
    const { held, received } = stored.sealedSecrets
      ? await this.sdlSecretsService.receiveReplacement(
          { userId: filedUserId, organizationId: stored.organizationId ?? null, dseq, sealedSecrets: stored.sealedSecrets },
          secretsRequest
        )
      : { held: {}, received: await this.sdlSecretsService.receive({ ...secretsRequest, inherited: {} }) };
    const supplied = this.#suppliedOrReject(received);
    const merged = this.#storedSecretsOf({ inherited: held, supplied, derived }, document);
    this.sdlSecretsService.assertStorable(merged, "stored");

    const { manifestVersion, manifest } = await this.#resolveDeployableSdl(sdl, { secrets: merged, isTrialing: !!wallet.isTrialing });
    const { deployment, groupSpecs } = await this.deploymentReaderService.findWithGroupSpecsByWalletAndDseq(wallet, dseq);
    this.#assertResourcesUnchanged(manifest.groupSpecs, groupSpecs);

    const recordedVersion = Buffer.from(manifestVersion).toString("base64");
    const sealedSecrets = await this.sdlSecretsService.sealForStorage({ userId: filedUserId, teamId: teamIdOf(wallet), dseq, secrets: merged });

    return {
      definition: {
        userId: filedUserId,
        dseq,
        sdl,
        manifestVersion: recordedVersion,
        sealedSecrets,
        name: input.name,
        expectedManifestVersion: input.ifManifestVersion ?? stored.manifestVersion
      },
      savedEvent: "DEPLOYMENT_DEFINITION_REPLACED",
      counts: {
        serviceCount: Object.keys(document.services ?? {}).length,
        keptSecretCount: Object.keys(merged).filter(name => Object.hasOwn(held, name) && merged[name] === held[name]).length,
        secretCount: Object.keys(merged).length,
        guarded: input.ifManifestVersion !== undefined
      },
      saved: { userId, dseq, manifestVersion: recordedVersion, ...organizationWalletOf(wallet), ...(changes ? { changes } : {}) },
      filedUserId,
      organizationId: stored.organizationId,
      prepared: { actingUserId: userId, wallet, dseq, resolved: { manifestVersion, manifest }, deployment }
    };
  }

  async #savePatch({ definition, savedEvent, counts, saved }: PatchWrite, ability: AnyAbility): Promise<{ name: string | null }> {
    const recorded = await this.deploymentSettingRepository.accessibleBy(ability, "update").replaceDefinitionIfVersionMatches(definition);

    if (!recorded) {
      throw createError(409, "Deployment definition changed concurrently, please retry", { errorCode: DEFINITION_CHANGED_ERROR_CODE });
    }

    this.logger.info({ event: savedEvent, userId: saved.userId, dseq: saved.dseq, ...counts });

    return { name: recorded.name };
  }

  /** Read from the row even right after the save, so a patch a newer one replaced is never applied on chain, however late it runs. */
  async #findDefinitionSavedAs(saved: SavedPatch, filedUserId: string, ability: AnyAbility): Promise<StoredDefinition | undefined> {
    const definition = await this.#findStoredDefinition({ userId: filedUserId, dseq: saved.dseq }, ability, NOT_PATCHABLE_MESSAGE);

    if (definition.manifestVersion === saved.manifestVersion) return definition;

    this.logger.info({ event: "DEPLOYMENT_PATCH_REPLACED", userId: saved.userId, dseq: saved.dseq });

    return undefined;
  }

  /** Resolved without trial limits, which refuse a patch when it is saved and never change the manifest it hashes. */
  async #prepareSavedDefinition(
    { saved, wallet, filedUserId }: { saved: SavedPatch; wallet: WalletInitialized; filedUserId: string },
    definition: StoredDefinition
  ): Promise<PreparedPatch> {
    const secrets = definition.sealedSecrets
      ? await this.sdlSecretsService.openStored({
          userId: filedUserId,
          organizationId: definition.organizationId ?? null,
          dseq: saved.dseq,
          sealedSecrets: definition.sealedSecrets
        })
      : {};
    const resolved = await this.#resolveSdl(definition.sdl, { secrets });
    const deployment = await this.deploymentReaderService.findByWalletAndDseqWithoutProviderStatus(wallet, saved.dseq);

    return { actingUserId: saved.userId, wallet, dseq: saved.dseq, resolved, deployment };
  }

  async #applyPrepared({ actingUserId, wallet, dseq, resolved, deployment, assertMayStillSign }: PreparedPatch): Promise<void> {
    await this.ensureDeploymentIsUpToDate({ userId: actingUserId, wallet, assertMayStillSign }, dseq, resolved.manifestVersion, deployment);
    await this.sendManifestToProviders({
      auth: { walletId: wallet.id },
      dseq,
      manifest: manifestToSortedJSON(resolved.manifest.groups),
      leases: deployment.leases
    });
    await this.restartTrialWorkloadProbe(wallet, dseq);
    await this.restartLeaseGpuDetection(wallet, dseq);
  }

  /** Sends no deployment update and no manifest, so only a definition resolving to the version the deployment already runs is recorded. */
  public async recordDefinitionByUserIdAndDseq(
    userId: string,
    dseq: string,
    input: CreateDeploymentDefinitionInput,
    ability: AnyAbility
  ): Promise<CreateDeploymentDefinitionResponse["data"]> {
    const sdlAsItRuns = this.#withUsdcPricesInUact(input.sdl, dseq);
    const { sdl, storedDocument, derived } = this.#storedSdlOf(sdlAsItRuns, sealedEnvOf(input), dseq);
    const wallet = await this.walletReaderService.getWalletByUserId(userId);
    const filedUserId = await this.signerService.filedUserIdOf(wallet, userId, dseq);
    await this.#assertNoDefinitionRecorded({ userId: filedUserId, dseq }, ability);

    const deployment = await this.deploymentReaderService.findByWalletAndDseqWithoutProviderStatus(wallet, dseq);
    const runningVersion = this.#runningVersionOf(deployment);
    const supplied = await this.#receiveSecrets(input, {});
    const stored = this.#storedSecretsOf({ inherited: {}, supplied, derived }, storedDocument);
    const { manifestVersion } = await this.#resolveSdl(sdlAsItRuns, { secrets: supplied });
    const recordedVersion = Buffer.from(manifestVersion).toString("base64");
    this.#assertIsRunningVersion(recordedVersion, runningVersion, { userId, dseq });

    const sealedSecrets = await this.sdlSecretsService.sealForStorage({ userId: filedUserId, teamId: teamIdOf(wallet), dseq, secrets: stored });
    const closed = deployment.deployment.state === "closed";
    const recorded = await this.#reportingPersistenceFailure({ userId, dseq, hasSealedSecrets: !!sealedSecrets }, () =>
      this.deploymentSettingRepository
        .accessibleBy(ability, "update")
        .recordDefinitionIfAbsent({ userId: filedUserId, dseq, sdl, manifestVersion: recordedVersion, sealedSecrets, closed })
    );

    if (!recorded) {
      throw this.#rejectHeldDefinition();
    }

    this.logger.info({ event: "DEPLOYMENT_DEFINITION_RECORDED", userId, dseq, secretCount: Object.keys(stored).length, closed });

    return { sdl, manifestVersion: recordedVersion };
  }

  /** No price is part of the manifest version, so restating one leaves the version a recorded definition must match as it was. */
  #withUsdcPricesInUact(submittedSdl: string, dseq: string): string {
    const { document } = this.#parseSubmitted(submittedSdl, dseq);

    return restateUsdcPricesInUact(document?.profiles?.placement) ? dump(document) : submittedSdl;
  }

  async #assertNoDefinitionRecorded(key: { userId: string; dseq: string }, ability: AnyAbility): Promise<void> {
    const setting = await this.deploymentSettingRepository.accessibleBy(ability, "read").findOneBy(key);

    if (setting?.sdl) {
      throw this.#rejectHeldDefinition();
    }
  }

  #rejectHeldDefinition() {
    return createError(409, "The console already holds a definition for this deployment", { errorCode: DEFINITION_EXISTS_ERROR_CODE });
  }

  /** The database fallback describes a deployment without the version it runs, which cannot tell a matching definition from any other. */
  #runningVersionOf(deployment: DeploymentResponse): string {
    if (deployment.deployment.hash === UNKNOWN_DB_PLACEHOLDER) {
      throw createError(503, "The version this deployment runs could not be read, please retry");
    }

    return deployment.deployment.hash;
  }

  #assertIsRunningVersion(recordedVersion: string, runningVersion: string, key: { userId: string; dseq: string }): void {
    if (recordedVersion !== runningVersion) {
      this.logger.info({ event: "DEPLOYMENT_DEFINITION_MISMATCHED", ...key });

      throw createError(422, "This SDL does not describe what the deployment is running, so it was not recorded. Update the deployment to apply it instead", {
        errorCode: DEFINITION_MISMATCH_ERROR_CODE
      });
    }
  }

  /** The probe is a backstopped extra, so failing to reschedule it must not fail an update the chain and the providers have already taken. */
  private async restartTrialWorkloadProbe(wallet: UserWalletOutput, dseq: string): Promise<void> {
    if (!wallet.isTrialing) return;

    try {
      await this.probeJobService.restartForUpdatedDeployment({ walletId: wallet.id, dseq, updatedAt: new Date() });
    } catch (error) {
      this.logger.error({ event: "TRIAL_WORKLOAD_PROBE_RESTART_FAILED", userId: wallet.userId, dseq, error });
    }
  }

  /** Reading a lease's gpus is an extra the update does not depend on, so failing to reschedule it must not fail an update the chain and the providers have already taken. */
  private async restartLeaseGpuDetection(wallet: UserWalletOutput, dseq: string): Promise<void> {
    try {
      await this.leaseGpuDetectionJobService.restartForUpdatedDeployment({ walletId: wallet.id, dseq, updatedAt: new Date() });
    } catch (error) {
      this.logger.error({ event: "LEASE_GPU_DETECTION_RESTART_FAILED", userId: wallet.userId, dseq, error });
    }
  }

  /** Read through the caller's own ability as well as their id, so a definition is unreachable by anyone the ability excludes even before the write re-checks it. */
  /**
   * A rename touches no definition, so it reads no stored SDL, computes no manifest version, broadcasts nothing and
   * pushes nothing. That is what lets it reach a deployment created before the console recorded SDLs, which the
   * patch path refuses outright. The chain read is the ownership check that path gets from its stored row.
   */
  async #renameByUserIdAndDseq(userId: string, dseq: string, name: string, ability: AnyAbility): Promise<PatchDeploymentResponse["data"]> {
    const wallet = await this.walletReaderService.getWalletByUserId(userId);
    const filedUserId = await this.signerService.filedUserIdOf(wallet, userId, dseq);
    const deployment = await this.deploymentReaderService.findByWalletAndDseqWithoutProviderStatus(wallet, dseq);
    const previousName = (await this.deploymentSettingRepository.accessibleBy(ability, "read").findOneBy({ userId: filedUserId, dseq }))?.name ?? null;

    const persistedName = await this.deploymentSettingRepository.accessibleBy(ability, "update").upsertName({ userId: filedUserId, dseq, name });

    this.logger.info({ event: "DEPLOYMENT_RENAMED", userId, dseq });
    await this.#recordRename({ userId, wallet, dseq, from: previousName, to: persistedName });

    return { ...deployment, name: persistedName };
  }

  /** A deployment the console held no name for is named from a browser's own copy of it, which is a backfill rather than a rename anyone made. */
  async #recordRename(rename: { userId: string; wallet: WalletInitialized; dseq: string; from: string | null; to: string | null }): Promise<void> {
    const { userId, wallet, dseq, from, to } = rename;
    if (!from || !to || from === to) return;

    await this.activityService.record({ ...renamedActivityOf({ userId, dseq, from, to }), organizationId: wallet.organizationId });
    await this.deploymentOrganizationActivityService.recordRenamed({ wallet, dseq }, userId, { from, to });
  }

  async #findStoredDefinition(key: { userId: string; dseq: string }, ability: AnyAbility, notFoundMessage: string): Promise<StoredDefinition> {
    const setting = await this.deploymentSettingRepository.accessibleBy(ability, "read").findOneBy(key);

    if (!setting?.sdl) {
      throw createError(404, notFoundMessage);
    }

    return {
      sdl: setting.sdl,
      name: setting.name,
      sealedSecrets: setting.sealedSecrets,
      manifestVersion: setting.manifestVersion ?? undefined,
      runtimeLimitHours: setting.runtimeLimitHours ?? undefined,
      organizationId: setting.organizationId ?? undefined
    };
  }

  /** The caller did not supply this document, so an unparseable one is the console's fault and never a 400. */
  #parseStored(sdl: string, key: { userId: string; dseq: string }): StorableSdl {
    const parsed = parseSdlForStorage(sdl);

    if (parsed.document === null) {
      this.logger.error({ event: "DEPLOYMENT_STORED_SDL_UNPARSEABLE", ...key });

      throw createError(500, "The SDL recorded for this deployment cannot be read", { errorCode: STORED_SDL_UNREADABLE_ERROR_CODE });
    }

    return parsed;
  }

  /** Carries the parsed document's own `mayShareNodes` rather than assuming it, so the alias-safe size estimate runs only for a document that actually anchors something. */
  #serialize(parsed: StorableSdl, key: { userId: string; dseq: string }): string {
    const { sdl, length } = sdlForStorage(parsed, SDL_MAX_LENGTH);

    if (sdl === null) {
      this.logger.warn({ event: "DEPLOYMENT_PATCHED_SDL_TOO_LARGE", ...key, length, maxLength: SDL_MAX_LENGTH });

      throw createError(400, `The patched SDL is too large: it exceeds the maximum of ${SDL_MAX_LENGTH} characters once stored`);
    }

    return sdl;
  }

  /** What the deployment held, overlaid by what the request supplied and then by what the patched document gave up, pruned to the names the document still references. */
  #mergeAndPrune(sets: { held: SdlSecrets; supplied: SdlSecrets; derived: SdlSecrets }, document: SDLInput): SdlSecrets {
    const referenced = this.#referencedNamesOf(document);

    this.#assertEverySuppliedNameIsReferenced(sets.supplied, referenced);

    const merged = prunedOverlayOf({ carried: sets.held, supplied: sets.supplied, derived: sets.derived }, referenced);

    this.sdlSecretsService.assertStorable(merged, "stored");

    return merged;
  }

  #referencedNamesOf(document: SDLInput): ReadonlySet<string> {
    return new Set(this.sdlReferenceService.declarationsOf(document, SECRET_REFERENCE_KIND).map(declaration => declaration.name));
  }

  /** A misspelt name is refused rather than dropped, so a caller cannot receive a 200 believing a credential rotated when nothing changed. */
  #assertEverySuppliedNameIsReferenced(supplied: SdlSecrets, referenced: ReadonlySet<string>): void {
    const unreferenced = Object.keys(supplied).filter(name => !referenced.has(name));

    if (unreferenced.length > 0) {
      throw this.#rejectInvalidSdl(unreferenced.map(unreferencedNameError));
    }
  }

  /** Must reach only the response field: the hash, the group specs and the recorded definition all still come from the resolved build above. */
  async #unresolvedManifestOf(sdl: string): Promise<string> {
    const result = await this.sdlService.generateManifest(sdl);

    if (!result.ok) {
      throw this.#rejectInvalidSdl(result.value);
    }

    return manifestToSortedJSON(result.value.groups);
  }

  /** Only the manifest version is taken from the resolved SDL: the resolved manifest itself must not leave this call, and a bad reference answers 400 before any deployment is looked up. */
  async #resolveSdl(sdl: string, options: { secrets?: SdlSecrets; isTrialing?: boolean }) {
    const result = await this.sdlService.generateResolvedManifest({ sdl, ...options, secrets: options.secrets ?? {} });

    if (!result.ok) {
      throw this.#rejectInvalidSdl(result.value);
    }

    return result.value;
  }

  /** Held only to a document a caller submits to run, so recording the definition of a deployment that already runs is never refused for it. */
  async #resolveDeployableSdl(sdl: string, options: { secrets?: SdlSecrets; isTrialing?: boolean }) {
    const resolved = await this.#resolveSdl(sdl, options);
    const missingGlobalExposure = findMissingGlobalExposure(resolved.manifest.groups);

    if (missingGlobalExposure) {
      throw this.#rejectInvalidSdl([missingGlobalExposure]);
    }

    return resolved;
  }

  async #receiveSecrets(input: Pick<CreateDeploymentInput, "sdl" | "sealedSecrets">, inherited: SdlSecrets): Promise<SdlSecrets> {
    return this.#suppliedOrReject(await this.sdlSecretsService.receive({ ...this.#secretsRequestOf(input), inherited }));
  }

  /** Reports through the same channel every other reference mistake uses, so a missing value reads identically whether the intake or substitution found it. */
  #suppliedOrReject(received: ReceiveSdlSecretsResult): SdlSecrets {
    if (!received.ok) {
      throw this.#rejectInvalidSdl(received.value);
    }

    return received.value;
  }

  #secretsRequestOf(input: Pick<CreateDeploymentInput, "sdl" | "sealedSecrets">): SdlSecretsRequest {
    const parsed = this.sdlService.parse(input.sdl);

    if (!parsed.ok) {
      throw this.#rejectInvalidSdl(parsed.value);
    }

    return { sdl: parsed.value, rawSdl: input.sdl, sealedSecrets: input.sealedSecrets };
  }

  /** The provider refuses such a manifest only after the definition is recorded and broadcast, and a deployment the chain could not describe is left to it. */
  #assertResourcesUnchanged(submitted: GroupSpec[], onChain: OnChainGroupSpec[] | null): void {
    const changedGroup = onChain && findGroupWithChangedResources(submitted, onChain);

    if (changedGroup) {
      throw createError(
        422,
        `The SDL changes the resources of group "${changedGroup}". An update cannot change a deployment's groups, compute resources, replica counts or globally exposed ports, so create a new deployment for this SDL instead`,
        { errorCode: RESOURCES_CHANGED_ERROR_CODE }
      );
    }
  }

  #rejectInvalidSdl(errors: ValidationError[]) {
    return createError(400, `Invalid SDL: ${errors.map(error => error.message).join(", ")}`);
  }

  private async ensureDeploymentIsUpToDate(
    { userId, wallet, assertMayStillSign }: { userId: string; wallet: UserWalletOutput; assertMayStillSign?: () => Promise<void> },
    dseq: string,
    manifestVersion: Uint8Array,
    deployment: DeploymentResponse
  ): Promise<void> {
    if (Buffer.from(manifestVersion).toString("base64") !== deployment.deployment.hash) {
      await assertMayStillSign?.();
      const message = this.rpcMessageService.getUpdateDeploymentMsg({
        owner: wallet.address!,
        dseq,
        hash: manifestVersion
      });

      await this.signerService.executeDecodedTxByUserWallet(wallet, [message], { actingUserId: userId });
    }
  }

  private async sendManifestToProviders({
    leases,
    auth,
    ...options
  }: {
    dseq: string;
    manifest: string;
    leases: DeploymentResponse["leases"];
    auth: { walletId: number };
  }): Promise<void> {
    const leaseProviders = new Set(leases.map(lease => lease.id.provider));
    for (const provider of leaseProviders) {
      await this.providerService.sendManifest({
        provider,
        ...options,
        auth: await this.providerService.toProviderAuth({ walletId: auth.walletId, provider })
      });
    }
  }
}
