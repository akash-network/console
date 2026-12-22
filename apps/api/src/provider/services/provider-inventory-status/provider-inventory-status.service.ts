import { singleton } from "tsyringe";

import { Memoize } from "@src/caching/helpers";
import {
  ProviderInventoryStateHttpService,
  type ProviderUptime
} from "@src/provider/services/provider-inventory-state-http/provider-inventory-state-http.service";
import { fromProviderInventory, type ProviderStatus } from "@src/utils/map/provider-status";

export type ProviderStatusLookup = (owner: string) => ProviderStatus;

export interface ProviderStatusDetail {
  status: ProviderStatus;
  uptime: { id: string; isOnline: boolean; checkDate: Date }[];
}

@singleton()
export class ProviderInventoryStatusService {
  readonly #httpService: ProviderInventoryStateHttpService;

  constructor(httpService: ProviderInventoryStateHttpService) {
    this.#httpService = httpService;
  }

  /** Every tracked provider when no owners are given. */
  async findStatuses(owners?: string[]): Promise<ProviderStatusLookup> {
    const [states, uptimes] = await Promise.all([this.#httpService.findProviderStates(owners), this.findUptimes()]);
    const stateByOwner = new Map(states.map(state => [state.owner, state]));
    const uptimeByOwner = new Map(uptimes.map(uptime => [uptime.owner, uptime]));

    return owner => fromProviderInventory(stateByOwner.get(owner), uptimeByOwner.get(owner));
  }

  async findStatusDetail(owner: string): Promise<ProviderStatusDetail> {
    const [state, uptime] = await Promise.all([this.#httpService.findProviderState(owner), this.#httpService.findProviderUptime(owner)]);

    return {
      status: fromProviderInventory(state ?? undefined, uptime ?? undefined),
      uptime: (uptime?.timeline ?? []).map(point => ({ id: point.checkDate, isOnline: point.isOnline, checkDate: new Date(point.checkDate) }))
    };
  }

  /** Lists every provider whatever the owners asked for, so it is shared between lookups instead of fetched per call. */
  @Memoize({ ttlInSeconds: 60 })
  async findUptimes(): Promise<ProviderUptime[]> {
    return await this.#httpService.findProviderUptimes();
  }
}
