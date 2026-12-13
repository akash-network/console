import type { SDLInput } from "@akashnetwork/chain-sdk";
import type { GroupSpec } from "@akashnetwork/chain-sdk/private-types/akash.v1beta4";
import type { Bid } from "@akashnetwork/http-sdk";
import { singleton } from "tsyringe";

import { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import type { RequestedGpu } from "@src/deployment/utils/blocked-gpu/blocked-gpu";
import {
  extractRequestedGpusFromBid,
  extractRequestedGpusFromGroupSpecs,
  extractRequestedGpusFromSdl,
  findBlockedGpus,
  formatGpuLabel,
  groupSpecsRequestGpu,
  toBlockedGpuSet
} from "@src/deployment/utils/blocked-gpu/blocked-gpu";

export type { RequestedGpu };

@singleton()
export class BlockedGpuService {
  constructor(
    private readonly billingConfig: BillingConfigService,
    private readonly featureFlags: FeatureFlagsService
  ) {}

  isEveryGpuBlocked(): boolean {
    return this.featureFlags.isEnabled(FeatureFlags.TRIAL_GPU_DISABLED);
  }

  /** A trial can't lease a GPU group while every GPU is blocked, so the trial size cap only needs to hold for the other groups. */
  excludeUnleasableGpuGroups(groups: GroupSpec[] | null | undefined): GroupSpec[] {
    if (!this.isEveryGpuBlocked()) return groups ?? [];
    return (groups ?? []).filter(group => !groupSpecsRequestGpu([group]));
  }

  findInSdl(sdl: SDLInput | null | undefined): RequestedGpu[] {
    return this.match(extractRequestedGpusFromSdl(sdl));
  }

  findInGroupSpecs(groups: GroupSpec[] | null | undefined): RequestedGpu[] {
    return this.match(extractRequestedGpusFromGroupSpecs(groups));
  }

  findInBid(bid: Bid): RequestedGpu[] {
    return this.match(extractRequestedGpusFromBid(bid));
  }

  isBlocked(gpu: RequestedGpu): boolean {
    return this.match([gpu]).length > 0;
  }

  formatList(gpus: RequestedGpu[]): string {
    return gpus.map(formatGpuLabel).join(", ");
  }

  hasBlockedModels(): boolean {
    return this.billingConfig.get("MANAGED_WALLET_TRIAL_BLOCKED_GPU_MODELS").length > 0;
  }

  private match(requested: RequestedGpu[]): RequestedGpu[] {
    const blocked = this.billingConfig.get("MANAGED_WALLET_TRIAL_BLOCKED_GPU_MODELS");
    if (!blocked.length) return [];
    return findBlockedGpus(requested, toBlockedGpuSet(blocked));
  }
}
