import { inject, singleton } from "tsyringe";

import type { GpuConfig } from "@src/gpu/config/env.config";
import { fromInventoryGpuNodes, type GpuNodeFilter, type GpuNodeRow, groupGpusForPricing, toGpuPricingRows } from "@src/gpu/lib/gpu-node-rows/gpu-node-rows";
import { GPU_CONFIG } from "@src/gpu/providers/config.provider";
import { GpuRepository } from "@src/gpu/repositories/gpu.repository";
import type { GpuType } from "@src/gpu/types/gpu.type";
import { ProviderInventoryCapacityHttpService } from "@src/provider/services/provider-inventory-capacity-http/provider-inventory-capacity-http.service";

@singleton()
export class ProviderInventoryGpuNodesService {
  readonly #capacityHttpService: ProviderInventoryCapacityHttpService;
  readonly #gpuRepository: GpuRepository;
  readonly #gpuConfig: GpuConfig;

  constructor(capacityHttpService: ProviderInventoryCapacityHttpService, gpuRepository: GpuRepository, @inject(GPU_CONFIG) gpuConfig: GpuConfig) {
    this.#capacityHttpService = capacityHttpService;
    this.#gpuRepository = gpuRepository;
    this.#gpuConfig = gpuConfig;
  }

  async getGpuList({ signedByAnyOf, ...filter }: GpuNodeFilter & { signedByAnyOf?: string[] }): Promise<GpuNodeRow[]> {
    const nodes = await this.#capacityHttpService.findGpuNodes({ signedByAnyOf, graceMinutes: this.#graceMinutes() });

    return fromInventoryGpuNodes(nodes, filter);
  }

  async getGpusForPricing(): Promise<GpuType[]> {
    const nodes = await this.#capacityHttpService.findGpuNodes({ graceMinutes: this.#graceMinutes() });
    const newestOwnerByHostUri = await this.#gpuRepository.findNewestOwnerByHostUri([...new Set(nodes.map(node => node.hostUri))]);

    return groupGpusForPricing(toGpuPricingRows(nodes, newestOwnerByHostUri));
  }

  #graceMinutes(): number {
    return this.#gpuConfig.PROVIDER_UPTIME_GRACE_PERIOD_MINUTES;
  }
}
