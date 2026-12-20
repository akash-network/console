import { minutesToMilliseconds } from "date-fns";
import { singleton } from "tsyringe";

import { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { memoizeAsync } from "@src/caching/helpers";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { BlockedGpuService } from "@src/deployment/services/blocked-gpu/blocked-gpu.service";
import type { TrialGpuAvailability } from "@src/gpu/http-schemas/gpu.schema";
import type { GpuNodeRow } from "@src/gpu/lib/gpu-node-rows/gpu-node-rows";
import { GpuRepository } from "@src/gpu/repositories/gpu.repository";
import { ProviderInventoryGpuNodesService } from "@src/gpu/services/provider-inventory-gpu-nodes/provider-inventory-gpu-nodes.service";
import { ProviderInventoryDelegationService } from "@src/provider/services/provider-inventory-delegation/provider-inventory-delegation.service";

@singleton()
export class TrialGpuAvailabilityService {
  constructor(
    private readonly gpuRepository: GpuRepository,
    private readonly billingConfig: BillingConfigService,
    private readonly blockedGpuService: BlockedGpuService,
    private readonly providerInventoryDelegationService: ProviderInventoryDelegationService,
    private readonly providerInventoryGpuNodesService: ProviderInventoryGpuNodesService
  ) {}

  async getFreeTrialGpus(): Promise<TrialGpuAvailability[]> {
    if (this.blockedGpuService.isEveryGpuBlocked()) return [];

    return await this.providerInventoryDelegationService.read({
      flag: FeatureFlags.PROVIDER_INVENTORY_GPUS,
      route: "/v1/trial-gpu-availability",
      fromProviderInventory: () => this.#getCachedFreeTrialGpusFromProviderInventory(),
      fromLegacy: () => this.#getCachedFreeTrialGpusFromChain()
    });
  }

  readonly #getCachedFreeTrialGpusFromProviderInventory = memoizeAsync(
    async () => this.#countFreeTrialGpus(await this.providerInventoryGpuNodesService.getGpuList({ signedByAnyOf: this.#allowedAuditors() })),
    {
      cacheItemLimit: 1,
      ttl: minutesToMilliseconds(1),
      name: "TrialGpuAvailabilityService#getFreeTrialGpusFromProviderInventory"
    }
  );

  readonly #getCachedFreeTrialGpusFromChain = memoizeAsync(
    async () => this.#countFreeTrialGpus(await this.gpuRepository.getGpuList({ signedByAnyOf: this.#allowedAuditors() })),
    {
      cacheItemLimit: 1,
      ttl: minutesToMilliseconds(1),
      name: "TrialGpuAvailabilityService#getFreeTrialGpus"
    }
  );

  #allowedAuditors(): string[] {
    return this.billingConfig.get("MANAGED_WALLET_LEASE_ALLOWED_AUDITORS");
  }

  #countFreeTrialGpus(gpuNodes: GpuNodeRow[]): TrialGpuAvailability[] {
    const freeUnitsByGpu = new Map<string, TrialGpuAvailability>();

    for (const gpuNode of gpuNodes) {
      const gpu = this.#toTrialAllowedGpu(gpuNode);
      if (!gpu) continue;

      const key = `${gpu.vendor}/${gpu.model}`;
      const freeUnits = Math.max(gpuNode.allocatable - gpuNode.allocated, 0);
      const existing = freeUnitsByGpu.get(key);

      if (existing) {
        existing.freeUnits += freeUnits;
      } else {
        freeUnitsByGpu.set(key, { ...gpu, freeUnits });
      }
    }

    return Array.from(freeUnitsByGpu.values())
      .filter(gpu => gpu.freeUnits > 0)
      .sort((a, b) => b.freeUnits - a.freeUnits || a.vendor.localeCompare(b.vendor) || a.model.localeCompare(b.model));
  }

  #toTrialAllowedGpu(gpuNode: GpuNodeRow) {
    if (!gpuNode.vendor || !gpuNode.modelName) return null;

    const gpu = { vendor: gpuNode.vendor.toLowerCase(), model: gpuNode.modelName.toLowerCase() };

    return this.blockedGpuService.isBlocked(gpu) ? null : gpu;
  }
}
