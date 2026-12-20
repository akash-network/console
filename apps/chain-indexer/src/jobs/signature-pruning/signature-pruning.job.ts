import { lt, max } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import type { EnvConfig } from "@src/config/env.config";
import { BlockSignatures } from "@src/db/schema";
import { APP_CONFIG } from "@src/providers/app-config.provider";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { LoggerService } from "@src/providers/logging.provider";

/** Kept beyond the window so an api role still configured with a slightly larger window during a rollout finds its oldest heights. */
export const PRUNE_MARGIN_BLOCKS = 1_000;

/** Deletes the commit signatures of heights older than the uptime window, counted back from the newest stored height. */
@singleton()
export class SignaturePruningJob {
  readonly #db: ChainDatabase;
  readonly #windowBlocks: number;
  readonly #logger: LoggerService;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(APP_CONFIG) config: EnvConfig, @inject(LoggerService) logger: LoggerService) {
    this.#db = db;
    this.#windowBlocks = config.VALIDATOR_SIGNATURE_WINDOW_BLOCKS;
    this.#logger = logger;
    this.#logger.setContext("SIGNATURE_PRUNING");
  }

  async run(): Promise<void> {
    const [{ newestHeight }] = await this.#db.select({ newestHeight: max(BlockSignatures.height) }).from(BlockSignatures);
    if (newestHeight === null) {
      this.#logger.info({ event: "SIGNATURE_PRUNING_EMPTY" });
      return;
    }

    const keptFromHeight = newestHeight - this.#windowBlocks - PRUNE_MARGIN_BLOCKS + 1;
    const { count } = await this.#db.delete(BlockSignatures).where(lt(BlockSignatures.height, keptFromHeight));

    this.#logger.info({ event: "SIGNATURES_PRUNED", deleted: count, keptFromHeight, newestHeight });
  }
}
