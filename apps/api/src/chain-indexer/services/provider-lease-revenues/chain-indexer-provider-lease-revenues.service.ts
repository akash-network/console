import { inject, singleton } from "tsyringe";

import type { ProviderRevenue } from "@src/billing/services/financial-stats/financial-stats.service";
import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { CHAIN_INDEXER_API_CLIENT } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { CHAIN_INDEXER_CONFIG } from "@src/chain-indexer/providers/chain-indexer-config.provider";

/** Serves the legacy provider revenue query of the internal financial stats from chain-indexer. */
@singleton()
export class ChainIndexerProviderLeaseRevenuesService {
  readonly #api: ChainIndexerApiClient;
  readonly #config: ChainIndexerConfig;

  constructor(@inject(CHAIN_INDEXER_API_CLIENT) api: ChainIndexerApiClient, @inject(CHAIN_INDEXER_CONFIG) config: ChainIndexerConfig) {
    this.#api = api;
    this.#config = config;
  }

  async findRevenues(leasesCreated: { memo: string; afterHeight: number }): Promise<ProviderRevenue[]> {
    const { data } = await this.#api.v1.listProviderLeaseRevenues(leasesCreated, {
      signal: AbortSignal.timeout(this.#config.CHAIN_INDEXER_SLOW_REQUEST_TIMEOUT_MS)
    });

    return data.map(revenue => ({ provider: revenue.hostUri, usdEarned: parseFloat(revenue.usdEarned) }));
  }
}
