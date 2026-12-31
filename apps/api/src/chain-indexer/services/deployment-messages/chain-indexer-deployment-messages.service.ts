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

type ChainIndexerDeploymentMessage = Awaited<ReturnType<ChainIndexerApiClient["v1"]["listDeploymentMessages"]>>["data"]["messages"][number];

const PAGE_SIZE = 100;

/** The legacy endpoint listed every message; a deployment withdrawn from every few minutes for months has tens of thousands, so only the newest are served. */
export const MAX_DEPLOYMENT_MESSAGE_PAGES = 10;

/** Serves the legacy list of a deployment's related messages from chain-indexer, newest first, reading its pages under one deadline. */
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
      return (await this.#readNewestPages(owner, dseq)).map(message => ({ txHash: message.txHash, date: new Date(message.datetime), type: message.type }));
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }

  async #readNewestPages(owner: string, dseq: string): Promise<ChainIndexerDeploymentMessage[]> {
    const signal = AbortSignal.timeout(this.#config.CHAIN_INDEXER_REQUEST_TIMEOUT_MS);
    const messages: ChainIndexerDeploymentMessage[] = [];
    let before: string | undefined;

    for (let page = 0; page < MAX_DEPLOYMENT_MESSAGE_PAGES; page++) {
      const { data } = await this.#api.v1.listDeploymentMessages({ owner, dseq, limit: PAGE_SIZE, before }, { signal });
      messages.push(...data.messages);
      if (data.nextCursor === null) break;
      before = data.nextCursor;
    }

    return messages;
  }
}
