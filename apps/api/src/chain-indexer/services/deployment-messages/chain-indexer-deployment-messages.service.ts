import { ApiError } from "@akashnetwork/openapi-sdk";
import { inject, singleton } from "tsyringe";

import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { CHAIN_INDEXER_API_CLIENT } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { CHAIN_INDEXER_CONFIG } from "@src/chain-indexer/providers/chain-indexer-config.provider";

export interface DeploymentRelatedMessage {
  txHash: string;
  date: Date;
  type: string;
}

/** Serves the legacy list of a deployment's related messages from chain-indexer. */
@singleton()
export class ChainIndexerDeploymentMessagesService {
  readonly #api: ChainIndexerApiClient;
  readonly #config: ChainIndexerConfig;

  constructor(@inject(CHAIN_INDEXER_API_CLIENT) api: ChainIndexerApiClient, @inject(CHAIN_INDEXER_CONFIG) config: ChainIndexerConfig) {
    this.#api = api;
    this.#config = config;
  }

  async getDeploymentRelatedMessages(owner: string, dseq: string): Promise<DeploymentRelatedMessage[] | null> {
    try {
      const { data } = await this.#api.v1.listDeploymentMessages(
        { owner, dseq },
        { signal: AbortSignal.timeout(this.#config.CHAIN_INDEXER_REQUEST_TIMEOUT_MS) }
      );
      return data.map(message => ({ txHash: message.txHash, date: new Date(message.datetime), type: message.type }));
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }
}
