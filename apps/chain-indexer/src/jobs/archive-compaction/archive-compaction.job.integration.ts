import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { decodeRecords } from "@src/archive/archive-codec";
import { BlockArchiveService } from "@src/archive/block-archive.service";
import { envSchema } from "@src/config/env.config";
import { IndexerState } from "@src/db/schema";
import { ArchiveCompactionJob, MAX_RANGES_PER_RUN } from "@src/jobs/archive-compaction/archive-compaction.job";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";

import { buildRawBlockRecord } from "@test/fakes/build-raw-block-record";
import { httpError, InMemoryObjectStore } from "@test/fakes/in-memory-object-store";

const FIRST_FULL_CHUNK = "raw-blocks/sandbox-01/chunks/0000001000-0000001999.ndjson.zst";
const SECOND_CHUNK = "raw-blocks/sandbox-01/chunks/0000002000-0000002999.ndjson.zst";

describe(ArchiveCompactionJob.name, () => {
  it("groups a range sync has passed into one chunk and deletes its staged blocks", async () => {
    const { job, store, logger } = await setup({ syncedHeight: 3_500, stagedHeights: heights(2_000, 3_500) });

    await job.run(new AbortController().signal);

    expect(decodeRecords(store.objects.get(SECOND_CHUNK)!)).toEqual(heights(2_000, 2_999).map(height => buildRawBlockRecord(height)));
    expect(stagedHeightsIn(store)).toEqual(heights(3_000, 3_500));
    expect(logger.info).toHaveBeenCalledWith({ event: "ARCHIVE_RANGE_COMPACTED", startHeight: 2_000, endHeight: 2_999 });
    expect(logger.info).toHaveBeenLastCalledWith({ event: "ARCHIVE_COMPACTION_RUN", compactedRanges: 1, oldestStagedHeight: 3_000, syncedHeight: 3_500 });
  });

  it("leaves a range alone until sync has committed its last block", async () => {
    const { job, store } = await setup({ syncedHeight: 2_998, stagedHeights: heights(2_000, 2_999) });

    await job.run(new AbortController().signal);

    expect(store.objects.has(SECOND_CHUNK)).toBe(false);
    expect(stagedHeightsIn(store)).toEqual(heights(2_000, 2_999));
  });

  it("compacts a range as soon as sync commits its last block", async () => {
    const { job, store } = await setup({ syncedHeight: 2_999, stagedHeights: heights(2_000, 2_999) });

    await job.run(new AbortController().signal);

    expect(store.objects.has(SECOND_CHUNK)).toBe(true);
    expect(stagedHeightsIn(store)).toEqual([]);
  });

  it("compacts nothing before sync has a checkpoint", async () => {
    const { job, store, logger } = await setup({ syncedHeight: null, stagedHeights: heights(1, 999) });

    await job.run(new AbortController().signal);

    expect(stagedHeightsIn(store)).toEqual(heights(1, 999));
    expect(logger.info).toHaveBeenLastCalledWith({ event: "ARCHIVE_COMPACTION_RUN", compactedRanges: 0, oldestStagedHeight: 1, syncedHeight: 0 });
  });

  it("fetches the blocks a range is missing from the chain", async () => {
    const { job, store, pool } = await setup({ syncedHeight: 3_000, stagedHeights: heights(2_002, 2_999) });

    await job.run(new AbortController().signal);

    expect(decodeRecords(store.objects.get(SECOND_CHUNK)!).map(record => record.height)).toEqual(heights(2_000, 2_999));
    expect(pool.getBlock.mock.calls.map(([height]) => height).sort()).toEqual([2_000, 2_001]);
    expect(stagedHeightsIn(store)).toEqual([]);
  });

  it("only deletes the staged blocks of a range whose chunk an earlier run already wrote", async () => {
    const { job, store, archive, pool } = await setup({ syncedHeight: 3_000, stagedHeights: [2_500, 2_501] });
    await archive.putChunkIfAbsent(
      { start: 2_000, end: 2_999 },
      heights(2_000, 2_999).map(height => buildRawBlockRecord(height))
    );
    const chunkBefore = store.objects.get(SECOND_CHUNK);

    await job.run(new AbortController().signal);

    expect(store.objects.get(SECOND_CHUNK)).toBe(chunkBefore);
    expect(stagedHeightsIn(store)).toEqual([]);
    expect(pool.getBlock).not.toHaveBeenCalled();
  });

  it("fails the run when a range's staged blocks cannot be deleted, so it does not go round the same range", async () => {
    const { job, store } = await setup({ syncedHeight: 5_000, stagedHeights: heights(2_000, 3_999) });
    store.failEveryDeleteWith = httpError(403, "delete denied");

    await expect(job.run(new AbortController().signal)).rejects.toThrow(
      "Staged blocks of 2000-2999 are still there after their chunk was written, oldest 2000"
    );

    expect(store.objects.has(SECOND_CHUNK)).toBe(true);
    expect(stagedHeightsIn(store)).toEqual(heights(2_000, 3_999));
  });

  it("deletes a staged block again when storage refused its delete once, and goes on to the next range", async () => {
    const { job, store, logger } = await setup({ syncedHeight: 5_000, stagedHeights: heights(2_000, 3_999) });
    store.failNextDeleteWith = httpError(503, "We encountered an internal error. Please try again.");

    await job.run(new AbortController().signal);

    expect(stagedHeightsIn(store)).toEqual([]);
    expect(logger.info).toHaveBeenLastCalledWith(expect.objectContaining({ event: "ARCHIVE_COMPACTION_RUN", compactedRanges: 2, oldestStagedHeight: null }));
  });

  it("keeps a block a backfill stages below the range while the range is compacted, when no chunk can cover it yet", async () => {
    const { job, store, archive, pool } = await setup({ syncedHeight: 3_000, stagedHeights: heights(2_002, 2_999) });
    pool.getBlock.mockImplementation(async height => {
      if (height < 2_000) {
        throw new Error(`height ${height} is pruned`);
      }
      await archive.putStagedBlockIfAbsent(buildRawBlockRecord(1_234));
      return buildRawBlockRecord(height).block;
    });

    await expect(job.run(new AbortController().signal)).rejects.toThrow("is pruned");

    expect(store.objects.has(SECOND_CHUNK)).toBe(true);
    expect(stagedHeightsIn(store)).toEqual([1_234]);
  });

  it("compacts a block a backfill staged below the range on the next iteration", async () => {
    const { job, store, archive, pool, logger } = await setup({ syncedHeight: 3_000, stagedHeights: heights(2_002, 2_999) });
    pool.getBlock.mockImplementation(async height => {
      await archive.putStagedBlockIfAbsent(buildRawBlockRecord(1_234));
      return buildRawBlockRecord(height).block;
    });

    await job.run(new AbortController().signal);

    expect(decodeRecords(store.objects.get(FIRST_FULL_CHUNK)!).map(record => record.height)).toEqual(heights(1_000, 1_999));
    expect(stagedHeightsIn(store)).toEqual([]);
    expect(logger.info).toHaveBeenLastCalledWith({ event: "ARCHIVE_COMPACTION_RUN", compactedRanges: 2, oldestStagedHeight: null, syncedHeight: 3_000 });
  });

  it("stops deleting a range's staged blocks once the run is aborted and leaves them to the next run", async () => {
    const { job, store, pool } = await setup({ syncedHeight: 3_000, stagedHeights: heights(2_002, 2_999) });
    const controller = new AbortController();
    pool.getBlock.mockImplementation(async height => {
      controller.abort();
      return buildRawBlockRecord(height).block;
    });

    await job.run(controller.signal);

    expect(store.objects.has(SECOND_CHUNK)).toBe(true);
    expect(stagedHeightsIn(store)).toEqual(heights(2_002, 2_999));
  });

  it("works a backlog off a bounded number of ranges at a time, oldest first", async () => {
    const backlogRanges = MAX_RANGES_PER_RUN + 1;
    const lastHeight = (backlogRanges + 1) * 1_000 - 1;
    const { job, store, logger } = await setup({ syncedHeight: lastHeight, stagedHeights: heights(1_000, lastHeight) });

    await job.run(new AbortController().signal);

    expect(stagedHeightsIn(store)).toEqual(heights(lastHeight - 999, lastHeight));
    expect(logger.info).toHaveBeenLastCalledWith(expect.objectContaining({ compactedRanges: MAX_RANGES_PER_RUN, oldestStagedHeight: lastHeight - 999 }));
  });

  it("starts no range once the run is aborted", async () => {
    const { job, store } = await setup({ syncedHeight: 3_000, stagedHeights: heights(2_000, 2_999) });
    const controller = new AbortController();
    controller.abort();

    await job.run(controller.signal);

    expect(store.objects.has(SECOND_CHUNK)).toBe(false);
  });

  it("reports an empty run when nothing is staged", async () => {
    const { job, logger } = await setup({ syncedHeight: 3_000, stagedHeights: [] });

    await job.run(new AbortController().signal);

    expect(logger.info).toHaveBeenLastCalledWith({ event: "ARCHIVE_COMPACTION_RUN", compactedRanges: 0, oldestStagedHeight: null, syncedHeight: 3_000 });
  });

  async function setup(input: { syncedHeight: number | null; stagedHeights: number[] }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(IndexerState);
    if (input.syncedHeight !== null) {
      await db.insert(IndexerState).values({ stream: "sync", lastHeight: input.syncedHeight, updatedAt: new Date("2026-12-15T00:00:00Z") });
    }

    const store = new InMemoryObjectStore();
    const config = envSchema.parse({ POSTGRES_DB_URI: "postgres://unit:unit@localhost:5432/unit", ARCHIVE_BUCKET: "raw-blocks" });
    const pool = mock<RpcClientPool>();
    pool.getStatus.mockResolvedValue({
      node_info: { network: "sandbox-01" },
      sync_info: { latest_block_height: "1", latest_block_time: "2026-01-01T00:00:00Z" }
    });
    pool.getBlock.mockImplementation(async height => buildRawBlockRecord(height).block);
    pool.getBlockResults.mockImplementation(async height => buildRawBlockRecord(height).block_results);
    const archive = new BlockArchiveService(store, config, pool, mock<LoggerService>());
    for (const height of input.stagedHeights) {
      await archive.putStagedBlockIfAbsent(buildRawBlockRecord(height));
    }

    const logger = mock<LoggerService>();
    const job = new ArchiveCompactionJob(archive, pool, db, logger);
    return { job, store, archive, pool, logger };
  }

  function heights(from: number, to: number): number[] {
    return Array.from({ length: to - from + 1 }, (_, offset) => from + offset);
  }

  function stagedHeightsIn(store: InMemoryObjectStore): number[] {
    const prefix = "raw-blocks/sandbox-01/blocks/";
    return [...store.objects.keys()]
      .filter(key => key.startsWith(prefix))
      .map(key => Number.parseInt(key.slice(prefix.length), 10))
      .sort((a, b) => a - b);
  }
});
