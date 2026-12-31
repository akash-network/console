import { singleton } from "tsyringe";

import { summarizeCluster } from "@src/domain/provider-state/provider-state";
import type { GpuNodesRequest, GpuNodesResponse } from "@src/http-schemas/gpu-nodes.schema";
import { ProviderStateRepository } from "@src/repositories/provider-state/provider-state.repository";

@singleton()
export class GpuNodesController {
  readonly #providerStateRepository: ProviderStateRepository;

  constructor(providerStateRepository: ProviderStateRepository) {
    this.#providerStateRepository = providerStateRepository;
  }

  async getGpuNodes({ signedBy, graceMinutes }: GpuNodesRequest): Promise<GpuNodesResponse> {
    const providers = await this.#providerStateRepository.findCurrentClustersByHost({ auditedByAnyOf: signedBy, graceMinutes });

    return {
      data: providers.flatMap(({ owner, hostUri, cluster }) =>
        summarizeCluster(cluster)
          .nodes.filter(node => node.gpuAllocatable > 0)
          .map(({ name, gpuAllocatable, gpuAllocated, gpus }) => ({ owner, hostUri, name, gpuAllocatable, gpuAllocated, gpus }))
      )
    };
  }
}
