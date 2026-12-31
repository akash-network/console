import { inject, singleton } from "tsyringe";

import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { CHAIN_INDEXER_API_CLIENT } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { CHAIN_INDEXER_CONFIG } from "@src/chain-indexer/providers/chain-indexer-config.provider";

/** chain-indexer counts at most this many blocks a request, so a longer range is summed one window after another. */
const MAX_BLOCKS_PER_REQUEST = 500_000;

/** Serves the frozen-wallet dashboard's count of wallets frozen by their owner or a grantee from chain-indexer. */
@singleton()
export class ChainIndexerOwnerWalletFreezesService {
  readonly #api: ChainIndexerApiClient;
  readonly #config: ChainIndexerConfig;

  constructor(@inject(CHAIN_INDEXER_API_CLIENT) api: ChainIndexerApiClient, @inject(CHAIN_INDEXER_CONFIG) config: ChainIndexerConfig) {
    this.#api = api;
    this.#config = config;
  }

  async countBetweenHeights({ firstHeight, lastHeight }: { firstHeight: number; lastHeight: number }): Promise<number> {
    let count = 0;

    for (let windowStart = firstHeight; windowStart <= lastHeight; windowStart += MAX_BLOCKS_PER_REQUEST) {
      const { data } = await this.#api.v1.getOwnerWalletFreezeCount(
        { firstHeight: windowStart, lastHeight: Math.min(windowStart + MAX_BLOCKS_PER_REQUEST - 1, lastHeight) },
        { signal: AbortSignal.timeout(this.#config.CHAIN_INDEXER_REQUEST_TIMEOUT_MS) }
      );
      count += data.count;
    }

    return count;
  }
}
