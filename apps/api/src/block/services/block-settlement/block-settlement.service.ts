import type { LoggerService } from "@akashnetwork/logging";
import { inject, singleton } from "tsyringe";

import { Memoize } from "@src/caching/helpers";
import { BlockRepository } from "@src/chain/repositories/block.repository";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core";
import { averageBlockTime } from "@src/utils/constants";

/** Indexers can still reprocess the blocks just behind their processed tip, so only blocks older than this are served as final. */
export const SETTLED_BLOCK_MARGIN = 50;

@singleton()
export class BlockSettlementService {
  readonly #logger: LoggerService;

  constructor(
    private readonly blockRepository: BlockRepository,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: BlockSettlementService.name });
  }

  /** A failed lookup only costs the response its long cache lifetime, never the response itself. */
  async isSettled(height: number): Promise<boolean> {
    try {
      return height <= (await this.getLatestProcessedHeight()) - SETTLED_BLOCK_MARGIN;
    } catch (error) {
      this.#logger.warn({ event: "SETTLED_HEIGHT_LOOKUP_FAILED", height, error });
      return false;
    }
  }

  @Memoize({ ttlInSeconds: averageBlockTime })
  async getLatestProcessedHeight(): Promise<number> {
    return await this.blockRepository.getLatestProcessedHeight();
  }
}
