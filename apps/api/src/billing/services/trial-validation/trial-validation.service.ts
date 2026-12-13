import { GroupSpec, MsgCreateDeployment } from "@akashnetwork/chain-sdk/private-types/akash.v1beta4";
import { MsgCreateLease } from "@akashnetwork/chain-sdk/private-types/akash.v1beta5";
import { BidHttpService, DeploymentHttpService } from "@akashnetwork/http-sdk";
import { Trace } from "@akashnetwork/instrumentation";
import { EncodeObject } from "@cosmjs/proto-signing";
import assert from "http-assert";
import createError from "http-errors";
import { inject, singleton } from "tsyringe";

import { STANDARD_TOP_UP_MIN_AMOUNT_USD } from "@src/billing/config";
import { getTrialEndsAt } from "@src/billing/lib/trial-window/trial-window";
import type { TrialWindow, UserWalletOutput } from "@src/billing/repositories";
import { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core";
import { AUDITOR, TRIAL_ATTRIBUTE, TRIAL_REGISTERED_ATTRIBUTE } from "@src/deployment/config/provider.config";
import { BlockedGpuService } from "@src/deployment/services/blocked-gpu/blocked-gpu.service";
import { bidOffersGpu, TRIAL_GPU_DISABLED_MESSAGE } from "@src/deployment/utils/blocked-gpu/blocked-gpu";
import { groupSpecsRequestGpuInterconnect } from "@src/deployment/utils/gpu-interconnect/gpu-interconnect";
import { findTrialResourceViolation } from "@src/deployment/utils/group-resources/group-resources";
import { ProviderRepository } from "@src/provider/repositories/provider/provider.repository";
import type { UserOutput } from "@src/user/repositories";
import { UserRepository } from "@src/user/repositories";

export const FAIR_USE_POLICY_REQUIRED_ERROR_CODE = "fair_use_policy_required";

@singleton()
export class TrialValidationService {
  private readonly logger: ReturnType<CreateLogger>;

  constructor(
    private readonly config: BillingConfigService,
    private readonly providerRepository: ProviderRepository,
    private readonly bidHttpService: BidHttpService,
    private readonly blockedGpuService: BlockedGpuService,
    private readonly userRepository: UserRepository,
    private readonly deploymentHttpService: DeploymentHttpService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.logger = createLogger({ context: TrialValidationService.name });
  }

  async validateLeaseProviders(decoded: EncodeObject, userWallet: UserWalletOutput, user: UserOutput) {
    if (decoded.typeUrl === `/${MsgCreateDeployment.$type}`) {
      const value = decoded.value as MsgCreateDeployment;

      if (!userWallet.isTrialing) {
        return true;
      }

      const isRegistered = user.userId;

      if (isRegistered) {
        this.validateAttribute(value.groups, TRIAL_REGISTERED_ATTRIBUTE);
      } else {
        this.validateAttribute(value.groups, TRIAL_ATTRIBUTE);
      }
    }

    return true;
  }

  @Trace()
  async validateLeaseProvidersAuditors(messages: EncodeObject[], _userWallet: UserWalletOutput) {
    const allowedAuditors = this.config.get("MANAGED_WALLET_LEASE_ALLOWED_AUDITORS");

    if (!allowedAuditors || allowedAuditors.length === 0) {
      return;
    }

    const bidIds = this.getLeaseBidIds(messages);
    if (bidIds.length === 0) return;

    const uniqueProviderAddresses = Array.from(new Set(bidIds.map(id => id.provider)));
    const providers = await this.providerRepository.getProvidersByAddressesWithAttributes(uniqueProviderAddresses);
    const providerMap = new Map(providers.map(provider => [provider.owner, provider]));

    for (const providerAddress of uniqueProviderAddresses) {
      const provider = providerMap.get(providerAddress);
      assert(provider, 404, `Provider ${providerAddress} not found`);

      const providerAuditors = provider.providerAttributeSignatures.map(signature => signature.auditor);
      const isAuditedByAllowedAuditor = providerAuditors.some(auditor => allowedAuditors.includes(auditor));

      assert(isAuditedByAllowedAuditor, 403, `Provider not authorized.`);
    }
  }

  getTopUpMinAmountUsd(userWallet: Pick<UserWalletOutput, "isTrialing">): number {
    return userWallet.isTrialing ? this.config.get("MANAGED_WALLET_TRIAL_MIN_TOP_UP_AMOUNT") : STANDARD_TOP_UP_MIN_AMOUNT_USD;
  }

  getTrialWindow(userWallet: Pick<UserWalletOutput, "isTrialing" | "activatedAt" | "createdAt">): TrialWindow {
    if (!userWallet.isTrialing) return { trialEndsAt: null, trialDurationDays: null };

    const trialDurationDays = this.config.get("TRIAL_ALLOWANCE_EXPIRATION_DAYS");

    return { trialEndsAt: getTrialEndsAt(userWallet, trialDurationDays), trialDurationDays };
  }

  validateTopUpAmount(userWallet: Pick<UserWalletOutput, "isTrialing" | "activatedAt"> | undefined, amountUsd: number) {
    if (!userWallet?.activatedAt) return;
    const min = this.getTopUpMinAmountUsd(userWallet);
    assert(
      amountUsd >= min,
      402,
      userWallet.isTrialing ? `First top-up must be at least $${min} while on the free trial.` : `Top-up must be at least $${min}.`
    );
  }

  @Trace()
  async validateDeploymentGpuModels(messages: EncodeObject[], userWallet: UserWalletOutput) {
    if (!userWallet.isTrialing) return;
    if (this.blockedGpuService.isEveryGpuBlocked()) return;

    const deploymentMessages = messages.filter(message => message.typeUrl === `/${MsgCreateDeployment.$type}`);
    if (deploymentMessages.length === 0) return;

    for (const message of deploymentMessages) {
      const groups = (message.value as MsgCreateDeployment).groups;
      const blocked = this.blockedGpuService.findInGroupSpecs(groups);
      if (blocked.length === 0) continue;

      assert(false, 402, `${this.blockedGpuService.formatList(blocked)} not available on free trial: Add funds to unlock GPU access`);
    }
  }

  @Trace()
  async validateDeploymentGpuInterconnect(messages: EncodeObject[], userWallet: UserWalletOutput) {
    if (!userWallet.isTrialing) return;
    if (this.blockedGpuService.isEveryGpuBlocked() || !this.blockedGpuService.hasBlockedModels()) return;

    const requestsInterconnect = messages
      .filter(message => message.typeUrl === `/${MsgCreateDeployment.$type}`)
      .some(message => groupSpecsRequestGpuInterconnect((message.value as MsgCreateDeployment).groups));

    assert(!requestsInterconnect, 402, "GPU interconnect not available on free trial: Add funds to unlock GPU interconnect");
  }

  @Trace()
  async validateDeploymentResources(messages: EncodeObject[], userWallet: UserWalletOutput) {
    if (!userWallet.isTrialing) return;

    const limits = {
      maxCpu: this.config.get("MANAGED_WALLET_TRIAL_MAX_CPU"),
      maxMemoryGi: this.config.get("MANAGED_WALLET_TRIAL_MAX_MEMORY_GI")
    };

    const deploymentMessages = messages.filter(message => message.typeUrl === `/${MsgCreateDeployment.$type}`);

    for (const message of deploymentMessages) {
      const violation = findTrialResourceViolation(this.blockedGpuService.excludeUnleasableGpuGroups((message.value as MsgCreateDeployment).groups), limits);
      if (!violation) continue;

      this.logger.info({
        event: "TRIAL_RESOURCE_LIMIT_REJECTED",
        kind: violation.kind,
        cpuMillis: violation.cpuMillis,
        memoryBytes: violation.memoryBytes,
        owner: userWallet.address,
        userId: userWallet.userId
      });

      assert(false, 403, violation.message);
    }
  }

  /** Checks the wallet's own user, so a create sent from a background job is judged as its request was rather than as the job's user. */
  @Trace()
  async validateFairUsePolicyAccepted(messages: EncodeObject[], userWallet: UserWalletOutput) {
    if (!userWallet.isTrialing) return;
    if (!messages.some(message => message.typeUrl === `/${MsgCreateDeployment.$type}`)) return;

    const user = userWallet.userId ? await this.userRepository.findById(userWallet.userId) : undefined;

    if (user?.fairUsePolicyAcceptedAt) return;

    this.logger.info({ event: "FAIR_USE_POLICY_NOT_ACCEPTED", userId: userWallet.userId, owner: userWallet.address });

    throw createError(403, "Accept the Fair Use Policy in Akash Console before deploying on the free trial", {
      errorCode: FAIR_USE_POLICY_REQUIRED_ERROR_CODE
    });
  }

  @Trace()
  async validateLeaseGpuModels(messages: EncodeObject[], userWallet: UserWalletOutput) {
    if (!userWallet.isTrialing) return;

    const leaseBidIds = this.getLeaseBidIds(messages);
    if (leaseBidIds.length === 0) return;

    const isEveryGpuBlocked = this.blockedGpuService.isEveryGpuBlocked();
    if (!isEveryGpuBlocked && !this.blockedGpuService.hasBlockedModels()) return;

    const uniqueDseqs = Array.from(new Set(leaseBidIds.map(id => id.dseq.toString())));
    const owner = userWallet.address!;

    const bidsByDseq = new Map<string, Awaited<ReturnType<BidHttpService["list"]>>>();
    const gpuGseqsByDseq = new Map<string, Set<number>>();
    await Promise.all(
      uniqueDseqs.map(async dseq => {
        bidsByDseq.set(dseq, await this.bidHttpService.list(owner, dseq));
        if (isEveryGpuBlocked) gpuGseqsByDseq.set(dseq, await this.findGseqsRequestingGpu(owner, dseq));
      })
    );

    for (const bidId of leaseBidIds) {
      const bids = bidsByDseq.get(bidId.dseq.toString()) ?? [];
      const bid = bids.find(
        b => b.bid.id.gseq === bidId.gseq && b.bid.id.oseq === bidId.oseq && b.bid.id.provider === bidId.provider && b.bid.id.bseq === bidId.bseq
      );
      assert(
        bid,
        403,
        `Referenced lease bid not found: dseq=${bidId.dseq}, gseq=${bidId.gseq}, oseq=${bidId.oseq}, provider=${bidId.provider}, bseq=${bidId.bseq}`
      );

      const isGpuGroup = !!gpuGseqsByDseq.get(bidId.dseq.toString())?.has(bidId.gseq);
      assert(!(isEveryGpuBlocked && (isGpuGroup || bidOffersGpu(bid))), 402, TRIAL_GPU_DISABLED_MESSAGE);

      const blocked = this.blockedGpuService.findInBid(bid);
      if (blocked.length === 0) continue;

      assert(false, 402, `${this.blockedGpuService.formatList(blocked)} not available on free trial: Add funds to unlock GPU access`);
    }
  }

  /** Read from the deployment on chain rather than the bid, since a provider writes the bid's offer and could leave its GPU out. */
  private async findGseqsRequestingGpu(owner: string, dseq: string): Promise<Set<number>> {
    const deployment = await this.deploymentHttpService.findByOwnerAndDseq(owner, dseq);
    assert("groups" in deployment, 403, `Referenced lease deployment not found: dseq=${dseq}`);

    const gpuGroups = deployment.groups.filter(group => group.group_spec.resources.some(unit => Number(unit.resource.gpu?.units?.val ?? 0) > 0));
    return new Set(gpuGroups.map(group => group.id.gseq));
  }

  private getLeaseBidIds(messages: EncodeObject[]): NonNullable<MsgCreateLease["bidId"]>[] {
    return messages
      .filter(message => message.typeUrl === `/${MsgCreateLease.$type}`)
      .map(message => (message.value as MsgCreateLease).bidId)
      .filter((id): id is NonNullable<MsgCreateLease["bidId"]> => !!id);
  }

  private validateAttribute(groups: GroupSpec[], key: string) {
    groups.forEach(group => {
      const hasAttribute = group.requirements?.attributes.some(attribute => {
        return attribute.key === key && attribute.value === "true";
      });

      const hasSignedByAllOf = group.requirements?.signedBy?.allOf.every(signedBy => {
        return signedBy === AUDITOR;
      });
      assert(hasAttribute && hasSignedByAllOf, 400, `provider not authorized: ${JSON.stringify(group.requirements?.attributes)}`);
    });
  }
}
