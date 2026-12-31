import createError from "http-errors";
import { singleton } from "tsyringe";

import { summarizeCluster } from "@src/domain/provider-state/provider-state";
import type { ProviderState, ProviderStatesRequest, ProviderStatesResponse } from "@src/http-schemas/provider-state.schema";
import { ProviderStateRepository, type ProviderStateRow } from "@src/repositories/provider-state/provider-state.repository";

@singleton()
export class ProviderStateController {
  readonly #providerStateRepository: ProviderStateRepository;

  constructor(providerStateRepository: ProviderStateRepository) {
    this.#providerStateRepository = providerStateRepository;
  }

  async listProviderStates({ owners }: ProviderStatesRequest): Promise<ProviderStatesResponse> {
    const rows = await this.#providerStateRepository.findProviderStates({ owners });
    return { data: rows.map(toProviderState) };
  }

  async getProviderState(owner: string): Promise<ProviderState> {
    const [row] = await this.#providerStateRepository.findProviderStates({ owners: [owner] });

    if (!row) {
      throw createError(404, `Provider ${owner} is not in the inventory`);
    }

    return toProviderState(row);
  }
}

function toProviderState({ cluster, isOnlineSince, lastSeenAt, ipLat, ipLon, ...row }: ProviderStateRow): ProviderState {
  return {
    ...row,
    isOnlineSince: isOnlineSince?.toISOString() ?? null,
    lastSeenAt: lastSeenAt?.toISOString() ?? null,
    ipLat: toCoordinate(ipLat),
    ipLon: toCoordinate(ipLon),
    ...summarizeCluster(cluster)
  };
}

function toCoordinate(value: string | null): number | null {
  if (value === null) return null;
  const coordinate = Number(value);
  return Number.isFinite(coordinate) ? coordinate : null;
}
