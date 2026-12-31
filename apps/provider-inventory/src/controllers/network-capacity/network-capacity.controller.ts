import { singleton } from "tsyringe";

import { sumNetworkCapacity } from "@src/domain/provider-state/provider-state";
import type { NetworkCapacityRequest, NetworkCapacityResponse } from "@src/http-schemas/network-capacity.schema";
import { ProviderStateRepository } from "@src/repositories/provider-state/provider-state.repository";

@singleton()
export class NetworkCapacityController {
  readonly #providerStateRepository: ProviderStateRepository;

  constructor(providerStateRepository: ProviderStateRepository) {
    this.#providerStateRepository = providerStateRepository;
  }

  async getNetworkCapacity({ graceMinutes }: NetworkCapacityRequest): Promise<NetworkCapacityResponse> {
    const providers = await this.#providerStateRepository.findCurrentClustersByHost({ graceMinutes });
    return sumNetworkCapacity(providers.map(provider => provider.cluster));
  }
}
