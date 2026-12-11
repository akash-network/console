import { ApiError } from "@akashnetwork/openapi-sdk";
import { inject, singleton } from "tsyringe";

import type { GetBlockByHeightResponse, ListBlocksResponse } from "@src/block/http-schemas/block.schema";
import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import { sumUaktFee, toLegacyError, toLegacyMessage } from "@src/chain-indexer/lib/legacy-transaction/legacy-transaction";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { CHAIN_INDEXER_API_CLIENT } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { CHAIN_INDEXER_CONFIG } from "@src/chain-indexer/providers/chain-indexer-config.provider";

type ChainIndexerBlock = Awaited<ReturnType<ChainIndexerApiClient["v1"]["getBlock"]>>["data"];
type ChainIndexerProposer = ChainIndexerBlock["proposer"];

/** Serves the legacy block list and block page shapes from chain-indexer. */
@singleton()
export class ChainIndexerBlocksService {
  readonly #api: ChainIndexerApiClient;
  readonly #config: ChainIndexerConfig;

  constructor(@inject(CHAIN_INDEXER_API_CLIENT) api: ChainIndexerApiClient, @inject(CHAIN_INDEXER_CONFIG) config: ChainIndexerConfig) {
    this.#api = api;
    this.#config = config;
  }

  async getBlocks(limit: number): Promise<ListBlocksResponse> {
    const { data } = await this.#api.v1.listBlocks({ limit }, { signal: this.#deadline() });
    return data.map(block => ({
      height: block.height,
      proposer: toLegacyProposer(block.proposer),
      transactionCount: block.transactionCount,
      totalTransactionCount: block.totalTransactionCount,
      datetime: block.datetime
    }));
  }

  async getBlockWithTransactionsByHeight(height: number): Promise<GetBlockByHeightResponse | null> {
    const block = isBlockHeight(height) ? await this.#findBlock(height) : null;
    if (!block) return null;

    return {
      height: block.height,
      datetime: block.datetime,
      proposer: { ...toLegacyProposer(block.proposer), avatarUrl: block.proposer.avatarUrl ?? undefined },
      hash: block.hash,
      gasUsed: block.transactions.reduce((sum, transaction) => sum + transaction.gasUsed, 0),
      gasWanted: block.transactions.reduce((sum, transaction) => sum + transaction.gasWanted, 0),
      transactions: block.transactions.map(transaction => ({
        hash: transaction.hash,
        isSuccess: transaction.code === 0,
        error: toLegacyError(transaction),
        fee: sumUaktFee(transaction.fee),
        datetime: block.datetime,
        messages: transaction.messages.map(message => toLegacyMessage(transaction.hash, message))
      }))
    };
  }

  async #findBlock(height: number): Promise<ChainIndexerBlock | null> {
    try {
      return (await this.#api.v1.getBlock({ height }, { signal: this.#deadline() })).data;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }

  #deadline(): AbortSignal {
    return AbortSignal.timeout(this.#config.CHAIN_INDEXER_REQUEST_TIMEOUT_MS);
  }
}

/** chain-indexer answers 400 to anything else, which would be logged as a failed delegation though no block can be there. */
function isBlockHeight(height: number): boolean {
  return Number.isSafeInteger(height) && height >= 1;
}

/** The legacy list only held blocks whose proposer it knew, so its fields were never empty; an unknown proposer is served with empty names instead of dropping the block. */
function toLegacyProposer(proposer: ChainIndexerProposer) {
  return {
    address: proposer.accountAddress ?? "",
    operatorAddress: proposer.operatorAddress ?? "",
    moniker: proposer.moniker ?? "",
    avatarUrl: proposer.avatarUrl
  };
}
