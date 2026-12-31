import { eq } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import type { ChunkRange, RawBlockRecord } from "@src/archive/archive-layout";
import { chunkRangeFor, fetchRawBlock, heightsIn } from "@src/archive/archive-layout";
import { BlockArchiveService } from "@src/archive/block-archive.service";
import { IndexerState } from "@src/db/schema";
import { mapWithConcurrency } from "@src/lib/map-with-concurrency/map-with-concurrency";
import { SYNC_STREAM } from "@src/pipeline/block-committer.service";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { LoggerService } from "@src/providers/logging.provider";
import { RpcClientPool } from "@src/rpc/rpc-client-pool.service";

/** A run past the job timeout is recorded as failed, so a backlog is worked off over several runs. */
export const MAX_RANGES_PER_RUN = 10;
const BLOCK_READ_CONCURRENCY = 25;

/** Groups the blocks live sync archived one object at a time into chunks, oldest range first, once sync has passed the whole range. */
@singleton()
export class ArchiveCompactionJob {
  readonly #archive: BlockArchiveService;
  readonly #pool: RpcClientPool;
  readonly #db: ChainDatabase;
  readonly #logger: LoggerService;

  constructor(
    @inject(BlockArchiveService) archive: BlockArchiveService,
    @inject(RpcClientPool) pool: RpcClientPool,
    @inject(CHAIN_DB) db: ChainDatabase,
    @inject(LoggerService) logger: LoggerService
  ) {
    this.#archive = archive;
    this.#pool = pool;
    this.#db = db;
    this.#logger = logger;
    this.#logger.setContext("ARCHIVE_COMPACTION");
  }

  async run(signal: AbortSignal): Promise<void> {
    const syncedHeight = await this.#readSyncedHeight();
    let compactedRanges = 0;
    let oldestStagedHeight = await this.#archive.oldestStagedHeight();

    while (oldestStagedHeight !== null && compactedRanges < MAX_RANGES_PER_RUN && !signal.aborted) {
      const range = chunkRangeFor(oldestStagedHeight);
      if (range.end > syncedHeight) {
        break;
      }

      await this.#compact(range, signal);
      compactedRanges++;
      await this.#deleteStagedBlocksLeftIn(range, signal);
      oldestStagedHeight = await this.#archive.oldestStagedHeight();
    }

    this.#logger.info({ event: "ARCHIVE_COMPACTION_RUN", compactedRanges, oldestStagedHeight, syncedHeight });
  }

  /** The chunk is written before the staged blocks are deleted, so a run that stops in between leaves both and the next run only deletes. */
  async #compact(range: ChunkRange, signal: AbortSignal): Promise<void> {
    const heights = heightsIn(range);
    if (!(await this.#archive.hasChunk(range))) {
      const records = await mapWithConcurrency(heights, BLOCK_READ_CONCURRENCY, height => this.#readBlock(height));
      await this.#archive.putChunkIfAbsent(range, records);
    }
    await this.#archive.deleteStagedBlocks(heights, signal);
    this.#logger.info({ event: "ARCHIVE_RANGE_COMPACTED", startHeight: range.start, endHeight: range.end });
  }

  /** Retries deletes storage refused with a passing 503, inside the range only, since a backfill may meanwhile stage blocks below it that no chunk covers. */
  async #deleteStagedBlocksLeftIn(range: ChunkRange, signal: AbortSignal): Promise<void> {
    const leftoverHeight = await this.#archive.oldestStagedHeight(range);
    if (leftoverHeight === null) {
      return;
    }

    await this.#archive.deleteStagedBlocks(heightsIn({ start: leftoverHeight, end: range.end }), signal);
    const stillStagedHeight = await this.#archive.oldestStagedHeight(range);
    if (stillStagedHeight !== null && !signal.aborted) {
      throw new Error(`Staged blocks of ${range.start}-${range.end} are still there after their chunk was written, oldest ${stillStagedHeight}`);
    }
  }

  async #readBlock(height: number): Promise<RawBlockRecord> {
    return (await this.#archive.getStagedBlock(height)) ?? (await fetchRawBlock(this.#pool, height));
  }

  async #readSyncedHeight(): Promise<number> {
    const [checkpoint] = await this.#db.select({ lastHeight: IndexerState.lastHeight }).from(IndexerState).where(eq(IndexerState.stream, SYNC_STREAM));
    return checkpoint?.lastHeight ?? 0;
  }
}
