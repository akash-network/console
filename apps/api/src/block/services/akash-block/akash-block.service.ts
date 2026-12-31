import { createOtelLogger } from "@akashnetwork/logging/otel";
import { singleton } from "tsyringe";

import { GetBlockByHeightResponse, ListBlocksResponse } from "@src/block/http-schemas/block.schema";
import { AkashBlockRepository } from "@src/block/repositories/akash-block/akash-block.repository";
import { Memoize } from "@src/caching/helpers";
import { ChainIndexerBlocksService } from "@src/chain-indexer/services/blocks/chain-indexer-blocks.service";
import { ChainIndexerDelegationService } from "@src/chain-indexer/services/delegation/chain-indexer-delegation.service";
import { averageBlockTime } from "@src/utils/constants";

const logger = createOtelLogger({ context: "AkashBlockService" });

/** On the legacy chain database a chain-indexer outage falls back to the legacy repository instead of a 500; under `CHAIN_DB_SOURCE=chain-indexer` it fails. */
@singleton()
export class AkashBlockService {
  constructor(
    private readonly akashBlockRepository: AkashBlockRepository,
    private readonly chainIndexerDelegation: ChainIndexerDelegationService,
    private readonly chainIndexerBlocks: ChainIndexerBlocksService
  ) {}

  @Memoize({ ttlInSeconds: averageBlockTime, maxEntries: 500 })
  async getBlocks(limit: number): Promise<ListBlocksResponse> {
    if (this.chainIndexerDelegation.isEnabled("blocks")) {
      try {
        return await this.chainIndexerBlocks.getBlocks(limit);
      } catch (error) {
        logger.error({ event: "CHAIN_INDEXER_DELEGATION_FAILED", endpoint: "blocks", error });
        if (this.chainIndexerDelegation.isChainIndexerOnly("blocks")) throw error;
      }
    }
    return await this.akashBlockRepository.getBlocks(limit);
  }

  @Memoize({ ttlInSeconds: 60, maxEntries: 500 })
  async getBlockWithTransactionsByHeight(height: number): Promise<GetBlockByHeightResponse | null> {
    if (this.chainIndexerDelegation.isEnabled("blocks")) {
      try {
        return await this.chainIndexerBlocks.getBlockWithTransactionsByHeight(height);
      } catch (error) {
        logger.error({ event: "CHAIN_INDEXER_DELEGATION_FAILED", endpoint: "blocks", height, error });
        if (this.chainIndexerDelegation.isChainIndexerOnly("blocks")) throw error;
      }
    }
    return await this.akashBlockRepository.getBlockWithTransactionsByHeight(height);
  }
}
