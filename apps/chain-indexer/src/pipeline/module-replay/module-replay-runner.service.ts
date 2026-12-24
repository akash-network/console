import { eq, lt, sql } from "drizzle-orm";
import { setTimeout as delay } from "node:timers/promises";
import { inject, singleton } from "tsyringe";

import { ArchiveBlockSource } from "@src/archive/archive-block-source";
import { BlockArchiveService } from "@src/archive/block-archive.service";
import type { EnvConfig } from "@src/config/env.config";
import { isIndexMaintenanceRunning } from "@src/db/deferred-index.service";
import { Blocks, IndexerState } from "@src/db/schema";
import { GenesisImportService } from "@src/genesis/genesis-import.service";
import { mapWithConcurrency } from "@src/lib/map-with-concurrency/map-with-concurrency";
import { retryWithBackoff } from "@src/lib/retry-with-backoff/retry-with-backoff";
import type { HandoffTailResult } from "@src/pipeline/block-committer.service";
import { BlockCommitterService, SYNC_STREAM } from "@src/pipeline/block-committer.service";
import { BlockDecoderService } from "@src/pipeline/block-decoder.service";
import { ChainContinuityError } from "@src/pipeline/chain-continuity-error";
import type { DecodedBlock } from "@src/pipeline/decoded-block";
import { ModuleResetService } from "@src/pipeline/module-replay/module-reset.service";
import type { ReplayableModule } from "@src/pipeline/modules";
import { REPLAY_HANDOFF_LOCK_KEY, replayStream } from "@src/pipeline/modules";
import { runRangePipeline } from "@src/pipeline/range-pipeline";
import { RunnerInterruptedError } from "@src/pipeline/runner-interrupted-error";
import { retryTransient } from "@src/pipeline/transient-retry";
import { APP_CONFIG } from "@src/providers/app-config.provider";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { LoggerService } from "@src/providers/logging.provider";
import { RpcClientPool } from "@src/rpc/rpc-client-pool.service";

/** Modules whose tables are logs of what every block added, which nothing but the block itself can bring back. */
const HISTORY_LOG_MODULES: ReadonlySet<ReplayableModule> = new Set(["events", "staking"]);
const FETCH_RETRY_MAX_ATTEMPTS = 5;
const FETCH_RETRY_BASE_MS = 1_000;

/** Bounds how long the handoff lock stalls live sync, and must exceed what sync commits during one replay pass or the replay never gets close enough to hand off. */
export const MAX_HANDOFF_TAIL_BLOCKS = 50;

/** The `replay:<module>` checkpoint doubles as the ownership marker: every full commit leaves the module to the replay until the marker comes off under the handoff lock. */
@singleton()
export class ModuleReplayRunnerService {
  readonly #db: ChainDatabase;
  readonly #pool: RpcClientPool;
  readonly #decoder: BlockDecoderService;
  readonly #committer: BlockCommitterService;
  readonly #archive: BlockArchiveService;
  readonly #genesisImport: GenesisImportService;
  readonly #moduleReset: ModuleResetService;
  readonly #config: EnvConfig;
  readonly #logger: LoggerService;

  #stopped = false;
  #lastHash: Buffer | null = null;

  constructor(
    @inject(CHAIN_DB) db: ChainDatabase,
    @inject(RpcClientPool) pool: RpcClientPool,
    @inject(BlockDecoderService) decoder: BlockDecoderService,
    @inject(BlockCommitterService) committer: BlockCommitterService,
    @inject(BlockArchiveService) archive: BlockArchiveService,
    @inject(GenesisImportService) genesisImport: GenesisImportService,
    @inject(ModuleResetService) moduleReset: ModuleResetService,
    @inject(APP_CONFIG) config: EnvConfig,
    @inject(LoggerService) logger: LoggerService
  ) {
    this.#db = db;
    this.#pool = pool;
    this.#decoder = decoder;
    this.#committer = committer;
    this.#archive = archive;
    this.#genesisImport = genesisImport;
    this.#moduleReset = moduleReset;
    this.#config = config;
    this.#logger = logger;
    this.#logger.setContext("REPLAY");
  }

  async start(): Promise<void> {
    let completed: boolean;

    try {
      completed = await this.#run();
    } catch (error) {
      if (this.#stopped) {
        throw new RunnerInterruptedError("Module replay stopped before the handoff", { cause: error });
      }
      throw error;
    }

    if (!completed) {
      throw new RunnerInterruptedError("Module replay stopped before the handoff");
    }
  }

  async dispose(): Promise<void> {
    this.#stopped = true;
  }

  async #run(): Promise<boolean> {
    const { BACKFILL_MODULE: module, BACKFILL_FROM_HEIGHT: fromHeight, BACKFILL_TO_HEIGHT: fixedEnd } = this.#config;
    if (module === undefined || fromHeight === undefined) {
      throw new Error("BACKFILL_MODULE and BACKFILL_FROM_HEIGHT are required for a module replay");
    }

    const stream = replayStream(module);
    const [marker, syncCheckpoint] = await Promise.all([this.#readCheckpointWithRetry(stream), this.#readCheckpointWithRetry(SYNC_STREAM)]);
    if (syncCheckpoint === null && fixedEnd === undefined) {
      throw new Error("BACKFILL_TO_HEIGHT is required for a module replay when no sync checkpoint exists");
    }
    if (syncCheckpoint !== null && fixedEnd !== undefined) {
      throw new Error("BACKFILL_TO_HEIGHT must be unset for a module replay while a sync checkpoint exists; the replay hands off at the sync checkpoint");
    }
    if (HISTORY_LOG_MODULES.has(module) && this.#config.BACKFILL_RESET_MODULE) {
      await this.#assertNoStoredBlockBelow(module, fromHeight);
    }

    let cursor: number;
    if (marker !== null && !this.#config.BACKFILL_RESET_MODULE) {
      cursor = marker + 1;
      this.#logger.info({ event: "REPLAY_RESUMED", module, stream, nextHeight: cursor });
    } else {
      await this.#begin(stream, module, fromHeight);
      cursor = fromHeight;
    }
    if (fixedEnd !== undefined && fixedEnd < cursor - 1) {
      throw new Error(
        `BACKFILL_TO_HEIGHT ${fixedEnd} is below height ${cursor - 1}, which this module replay already reached; with no sync checkpoint it would wait forever`
      );
    }

    if (module === "balance" && this.#config.GENESIS_IMPORT) {
      await this.#genesisImport.ensureSeeded(fromHeight);
    }
    if (module === "staking" && this.#config.GENESIS_IMPORT) {
      await this.#genesisImport.seedValidatorPowers(fromHeight);
    }
    await this.#seedContinuityHash(cursor);
    this.#archive.logState();

    while (!this.#stopped) {
      const target = (await this.#readCheckpointWithRetry(SYNC_STREAM)) ?? fixedEnd;
      if (target === undefined) {
        throw new Error("The sync checkpoint disappeared during the module replay");
      }

      if (target < cursor - 1) {
        await delay(this.#config.SYNC_POLL_INTERVAL_MS);
        continue;
      }

      if (target - cursor + 1 > MAX_HANDOFF_TAIL_BLOCKS) {
        const lastCommittedHeight = await this.#replayRange(cursor, target, stream, module);
        if (lastCommittedHeight < target) {
          return false;
        }
        cursor = target + 1;
        continue;
      }

      const handoff = await this.#handOff(stream, module, cursor, fixedEnd);
      if (handoff.completed) {
        this.#logger.info({ event: "REPLAY_COMPLETED", module, fromHeight, handoffHeight: handoff.lastReplayedHeight });
        return true;
      }
    }

    return false;
  }

  /** A reset empties the whole log, so a replay starting above a stored block would leave that block without its entries for good, and every read of it would report none. */
  async #assertNoStoredBlockBelow(module: ReplayableModule, fromHeight: number): Promise<void> {
    const [earlierBlock] = await this.#db.select({ height: Blocks.height }).from(Blocks).where(lt(Blocks.height, fromHeight)).limit(1);
    if (earlierBlock) {
      throw new Error(
        `BACKFILL_FROM_HEIGHT ${fromHeight} is above stored block ${earlierBlock.height}; a reset replay of the ${module} module must start at the first stored block`
      );
    }
  }

  /** The marker is written (and the module emptied) under the handoff lock, so no full commit already past its marker read can write the module after the reset. */
  async #begin(stream: string, module: ReplayableModule, fromHeight: number): Promise<void> {
    await this.#db.transaction(async tx => {
      await tx.execute(sql.raw(`SELECT pg_advisory_xact_lock(${REPLAY_HANDOFF_LOCK_KEY})`));
      await this.#assertSyncReachedStart(tx, module, fromHeight);
      await tx
        .insert(IndexerState)
        .values({ stream, lastHeight: fromHeight - 1, updatedAt: new Date() })
        .onConflictDoUpdate({ target: IndexerState.stream, set: { lastHeight: fromHeight - 1, updatedAt: new Date() } });
      if (this.#config.BACKFILL_RESET_MODULE) {
        await this.#moduleReset.reset(tx, module);
      }
    });
    this.#logger.info({ event: "REPLAY_STARTED", module, stream, fromHeight, reset: this.#config.BACKFILL_RESET_MODULE });
  }

  /** Sync skips the module once the marker exists, so a replay starting past the block after the sync checkpoint would leave the blocks in between without the module for good. */
  async #assertSyncReachedStart(tx: ChainTransaction, module: ReplayableModule, fromHeight: number): Promise<void> {
    const [sync] = await tx.select({ lastHeight: IndexerState.lastHeight }).from(IndexerState).where(eq(IndexerState.stream, SYNC_STREAM));
    if (sync && fromHeight - 1 > sync.lastHeight) {
      this.#logger.error({ event: "REPLAY_START_ABOVE_SYNC", module, fromHeight, syncCheckpoint: sync.lastHeight });
      throw new Error(
        `BACKFILL_FROM_HEIGHT ${fromHeight} is above the block after the sync checkpoint ${sync.lastHeight}; a module replay must start at or below ${sync.lastHeight + 1}`
      );
    }
  }

  async #replayRange(startHeight: number, endHeight: number, stream: string, module: ReplayableModule): Promise<number> {
    const modules = new Set<ReplayableModule>([module]);
    const source = new ArchiveBlockSource({ archive: this.#archive, pool: this.#pool, logger: this.#logger, startHeight, endHeight });

    const progress = await runRangePipeline({
      startHeight,
      endHeight,
      concurrency: this.#config.BACKFILL_CONCURRENCY,
      batchSize: this.#config.BACKFILL_BATCH_SIZE,
      fetch: height => this.#fetchAndDecode(height, source),
      inspect: block => {
        this.#verifyContinuity(this.#lastHash, block);
        this.#lastHash = block.hash;
      },
      commit: async blocks => {
        const height = blocks[blocks.length - 1].height;
        await this.#retryTransient(() => this.#committer.commitBatch(blocks, { stream, modules }), { event: "REPLAY_COMMIT_RETRY", height });
        this.#logger.info({ event: "REPLAY_PROGRESS", module, height, endHeight });
      },
      isStopped: () => this.#stopped
    });

    return progress.lastCommittedHeight;
  }

  async #handOff(stream: string, module: ReplayableModule, nextHeight: number, fixedEnd: number | undefined): Promise<HandoffTailResult> {
    return await this.#retryTransient(
      () =>
        this.#committer.commitHandoffTail({
          stream,
          modules: new Set([module]),
          nextHeight,
          endWithoutSync: fixedEnd,
          maxBlocks: MAX_HANDOFF_TAIL_BLOCKS,
          loadBlocks: (fromHeight, toHeight) => this.#loadTail(fromHeight, toHeight)
        }),
      { event: "REPLAY_HANDOFF_RETRY", height: nextHeight - 1 }
    );
  }

  /** The hash chain is checked from the last replayed block without advancing it, so a tail whose transaction fails is verified from the same block when retried. */
  async #loadTail(fromHeight: number, toHeight: number): Promise<DecodedBlock[]> {
    const source = new ArchiveBlockSource({ archive: this.#archive, pool: this.#pool, logger: this.#logger, startHeight: fromHeight, endHeight: toHeight });
    const heights = Array.from({ length: toHeight - fromHeight + 1 }, (_, offset) => fromHeight + offset);
    const blocks = await mapWithConcurrency(heights, this.#config.BACKFILL_CONCURRENCY, height => this.#fetchAndDecode(height, source));

    let previousHash = this.#lastHash;
    for (const block of blocks) {
      this.#verifyContinuity(previousHash, block);
      previousHash = block.hash;
    }

    return blocks;
  }

  async #retryTransient<T>(operation: () => Promise<T>, logContext: { event: string; height?: number }): Promise<T> {
    return await retryTransient(operation, {
      isStopped: () => this.#stopped,
      logger: this.#logger,
      logContext,
      indexRestore: { isRunning: () => isIndexMaintenanceRunning(this.#db) }
    });
  }

  async #fetchAndDecode(height: number, source: ArchiveBlockSource): Promise<DecodedBlock> {
    const record = await retryWithBackoff(() => source.getRecord(height), {
      maxAttempts: FETCH_RETRY_MAX_ATTEMPTS,
      baseDelayMs: FETCH_RETRY_BASE_MS,
      shouldRethrow: () => this.#stopped,
      onRetry: (error, attempt, delayMs) => this.#logger.warn({ event: "REPLAY_FETCH_RETRY", height, attempt, delayMs, error })
    });
    return this.#decoder.decode(record.block, record.block_results);
  }

  #verifyContinuity(previousHash: Buffer | null, block: DecodedBlock): void {
    if (previousHash && block.parentHash && !block.parentHash.equals(previousHash)) {
      this.#logger.error({
        event: "REPLAY_CONTINUITY_BROKEN",
        height: block.height,
        expectedParentHash: previousHash.toString("hex"),
        actualParentHash: block.parentHash.toString("hex")
      });
      throw new ChainContinuityError(`Parent hash mismatch at height ${block.height}; halting replay`);
    }
  }

  async #seedContinuityHash(startHeight: number): Promise<void> {
    const [previousBlock] = await this.#db
      .select()
      .from(Blocks)
      .where(eq(Blocks.height, startHeight - 1));
    this.#lastHash = previousBlock?.hash ?? null;
  }

  async #readCheckpointWithRetry(stream: string): Promise<number | null> {
    return this.#retryTransient(() => this.#readCheckpoint(stream), { event: "REPLAY_CHECKPOINT_READ_RETRY" });
  }

  async #readCheckpoint(stream: string): Promise<number | null> {
    const [state] = await this.#db.select().from(IndexerState).where(eq(IndexerState.stream, stream));
    return state?.lastHeight ?? null;
  }
}
