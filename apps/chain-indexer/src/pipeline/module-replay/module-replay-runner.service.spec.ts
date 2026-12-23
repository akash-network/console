import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { BlockArchiveService } from "@src/archive/block-archive.service";
import { envSchema } from "@src/config/env.config";
import { IndexerState } from "@src/db/schema";
import type { GenesisImportService } from "@src/genesis/genesis-import.service";
import type { BlockCommitterService, CommitOptions, HandoffTailInput } from "@src/pipeline/block-committer.service";
import type { BlockDecoderService } from "@src/pipeline/block-decoder.service";
import type { DecodedBlock } from "@src/pipeline/decoded-block";
import { MAX_HANDOFF_TAIL_BLOCKS, ModuleReplayRunnerService } from "@src/pipeline/module-replay/module-replay-runner.service";
import type { ModuleResetService } from "@src/pipeline/module-replay/module-reset.service";
import type { ReplayableModule } from "@src/pipeline/modules";
import { REPLAY_HANDOFF_LOCK_KEY } from "@src/pipeline/modules";
import { RunnerInterruptedError } from "@src/pipeline/runner-interrupted-error";
import type { ChainDatabase } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import type { RpcBlockResult } from "@src/rpc/rpc-types";

describe(ModuleReplayRunnerService.name, () => {
  it("starts a fresh replay under the handoff lock, records the marker below the range start and resets the module when asked", async () => {
    const { runner, executed, markerUpserts, moduleReset, resetCallsAtFirstLock } = setup({ module: "provider", fromHeight: 1, toHeight: 3, reset: true });

    await runner.start();

    expect(renderSql(executed[0]).sql).toBe(`SELECT pg_advisory_xact_lock(${REPLAY_HANDOFF_LOCK_KEY})`);
    expect(markerUpserts[0]).toEqual({ table: IndexerState, rows: expect.objectContaining({ stream: "replay:provider", lastHeight: 0 }) });
    expect(moduleReset.reset).toHaveBeenCalledWith(expect.anything(), "provider");
    expect(resetCallsAtFirstLock()).toBe(0);
  });

  it.each(["events", "staking"] as const)("refuses to reset the log of the %s module from above a stored block, before emptying anything", async module => {
    const { runner, moduleReset, markerUpserts } = setup({
      module,
      fromHeight: 500,
      toHeight: 600,
      reset: true,
      genesisImportEnabled: true,
      storedBlockBelowStart: 1
    });

    await expect(runner.start()).rejects.toThrow("BACKFILL_FROM_HEIGHT 500 is above stored block 1");
    expect(moduleReset.reset).not.toHaveBeenCalled();
    expect(markerUpserts).toEqual([]);
  });

  it("resets the event log from the first stored block", async () => {
    const { runner, moduleReset } = setup({ module: "events", fromHeight: 1, toHeight: 3, reset: true });

    await runner.start();

    expect(moduleReset.reset).toHaveBeenCalledWith(expect.anything(), "events");
  });

  it("replays the event log from above a stored block when it does not reset", async () => {
    const { runner, tails } = setup({ module: "events", fromHeight: 500, toHeight: 502, storedBlockBelowStart: 1 });

    await runner.start();

    expect(tails.map(tail => tail.loadedHeights)).toEqual([[500, 501, 502]]);
  });

  it("resets another module from above a stored block, since its rows may start later", async () => {
    const { runner, moduleReset } = setup({ module: "gov", fromHeight: 500, toHeight: 502, reset: true, storedBlockBelowStart: 1 });

    await runner.start();

    expect(moduleReset.reset).toHaveBeenCalledWith(expect.anything(), "gov");
  });

  it("resumes from the marker without resetting", async () => {
    const { runner, pool, moduleReset, markerUpserts } = setup({ module: "provider", fromHeight: 1, toHeight: 6, marker: 3 });

    await runner.start();

    expect(moduleReset.reset).not.toHaveBeenCalled();
    expect(markerUpserts).toEqual([]);
    expect(pool.getBlock).not.toHaveBeenCalledWith(3);
    expect(pool.getBlock).toHaveBeenCalledWith(4);
  });

  it("fails a resume whose BACKFILL_TO_HEIGHT is below the height already replayed, instead of waiting for a sync that is not running", async () => {
    const { runner, pool, tails } = setup({ module: "provider", fromHeight: 1, toHeight: 6, marker: 10 });

    await expect(runner.start()).rejects.toThrow("BACKFILL_TO_HEIGHT 6 is below height 10");
    expect(pool.getBlock).not.toHaveBeenCalled();
    expect(tails).toEqual([]);
  });

  it("completes a resume that already stands at BACKFILL_TO_HEIGHT in an empty tail", async () => {
    const { runner, tails } = setup({ module: "provider", fromHeight: 1, toHeight: 6, marker: 6 });

    await runner.start();

    expect(tails.map(tail => [tail.nextHeight, tail.loadedHeights])).toEqual([[7, []]]);
  });

  it("replays a long fixed range in batches without the lock and removes the marker in an empty tail", async () => {
    const { runner, commits, tails, logger } = setup({ module: "provider", fromHeight: 1, toHeight: 120, batchSize: 60 });

    await runner.start();

    expect(commits.map(commit => [commit.heights[0], commit.heights.at(-1)])).toEqual([
      [1, 60],
      [61, 120]
    ]);
    expect(commits.every(commit => commit.options.stream === "replay:provider" && [...(commit.options.modules ?? [])].join() === "provider")).toBe(true);
    expect(tails).toEqual([
      { stream: "replay:provider", modules: ["provider"], nextHeight: 121, endWithoutSync: 120, maxBlocks: MAX_HANDOFF_TAIL_BLOCKS, loadedHeights: [] }
    ]);
    expect(logger.info).toHaveBeenCalledWith({ event: "REPLAY_COMPLETED", module: "provider", fromHeight: 1, handoffHeight: 120 });
  });

  it("replays a fixed range within the tail bound entirely in the tail", async () => {
    const { runner, commits, tails, logger } = setup({ module: "provider", fromHeight: 1, toHeight: 5, batchSize: 2 });

    await runner.start();

    expect(commits).toEqual([]);
    expect(tails).toEqual([
      { stream: "replay:provider", modules: ["provider"], nextHeight: 1, endWithoutSync: 5, maxBlocks: MAX_HANDOFF_TAIL_BLOCKS, loadedHeights: [1, 2, 3, 4, 5] }
    ]);
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "REPLAY_COMPLETED", module: "provider", handoffHeight: 5 }));
  });

  it("fails before touching anything when no sync checkpoint exists and BACKFILL_TO_HEIGHT is unset", async () => {
    const { runner, moduleReset, pool } = setup({ module: "provider", fromHeight: 1, reset: true });

    await expect(runner.start()).rejects.toThrow("BACKFILL_TO_HEIGHT is required");
    expect(moduleReset.reset).not.toHaveBeenCalled();
    expect(pool.getBlock).not.toHaveBeenCalled();
  });

  it("fails before touching anything when BACKFILL_TO_HEIGHT is set while a sync checkpoint exists", async () => {
    const { runner, moduleReset } = setup({ module: "provider", fromHeight: 1, toHeight: 5, syncCheckpoints: [10] });

    await expect(runner.start()).rejects.toThrow("BACKFILL_TO_HEIGHT must be unset");
    expect(moduleReset.reset).not.toHaveBeenCalled();
  });

  it("refuses a fresh replay starting past the block after the sync checkpoint, before writing the marker or resetting", async () => {
    const { runner, moduleReset, markerUpserts, logger, pool } = setup({ module: "akash", fromHeight: 102, reset: true, syncCheckpoints: [100] });

    await expect(runner.start()).rejects.toThrow(
      "BACKFILL_FROM_HEIGHT 102 is above the block after the sync checkpoint 100; a module replay must start at or below 101"
    );
    expect(markerUpserts).toEqual([]);
    expect(moduleReset.reset).not.toHaveBeenCalled();
    expect(pool.getBlock).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith({ event: "REPLAY_START_ABOVE_SYNC", module: "akash", fromHeight: 102, syncCheckpoint: 100 });
  });

  it("refuses a reset over an existing marker that would restart past the block after the sync checkpoint", async () => {
    const { runner, moduleReset, markerUpserts } = setup({ module: "gov", fromHeight: 150, reset: true, marker: 90, syncCheckpoints: [100] });

    await expect(runner.start()).rejects.toThrow("BACKFILL_FROM_HEIGHT 150 is above the block after the sync checkpoint 100");
    expect(markerUpserts).toEqual([]);
    expect(moduleReset.reset).not.toHaveBeenCalled();
  });

  it("starts a replay at the block right after the sync checkpoint and hands off without a gap", async () => {
    const { runner, markerUpserts, tails, logger } = setup({ module: "gov", fromHeight: 101, syncCheckpoints: [100] });

    await runner.start();

    expect(markerUpserts[0]).toEqual({ table: IndexerState, rows: expect.objectContaining({ stream: "replay:gov", lastHeight: 100 }) });
    expect(tails.map(tail => [tail.nextHeight, tail.loadedHeights])).toEqual([[101, []]]);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("catches up to the sync checkpoint in batches and hands off the blocks sync committed meanwhile in the tail", async () => {
    const { runner, commits, tails, logger } = setup({ module: "gov", fromHeight: 1, batchSize: 40, syncCheckpoints: [100, 100, 100, 103] });

    await runner.start();

    expect(commits.map(commit => [commit.heights[0], commit.heights.at(-1)])).toEqual([
      [1, 40],
      [41, 80],
      [81, 100]
    ]);
    expect(tails.map(tail => [tail.nextHeight, tail.loadedHeights])).toEqual([[101, [101, 102, 103]]]);
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "REPLAY_COMPLETED", module: "gov", handoffHeight: 103 }));
  });

  it("catches up in batches when exactly one block more than the tail bound remains", async () => {
    const { runner, commits, tails } = setup({ module: "gov", fromHeight: 1, marker: 10, syncCheckpoints: [10 + MAX_HANDOFF_TAIL_BLOCKS + 1] });

    await runner.start();

    expect(commits.map(commit => [commit.heights[0], commit.heights.at(-1)])).toEqual([[11, 61]]);
    expect(tails.map(tail => [tail.nextHeight, tail.loadedHeights])).toEqual([[62, []]]);
  });

  it("hands off a remainder exactly as long as the tail bound without a catch-up batch", async () => {
    const { runner, commits, tails } = setup({ module: "gov", fromHeight: 1, marker: 10, syncCheckpoints: [10 + MAX_HANDOFF_TAIL_BLOCKS] });

    await runner.start();

    expect(commits).toEqual([]);
    expect(tails.map(tail => [tail.nextHeight, tail.loadedHeights.length])).toEqual([[11, MAX_HANDOFF_TAIL_BLOCKS]]);
  });

  it("hands off in one tail when sync commits another block before the lock is taken", async () => {
    const { runner, commits, tails, logger } = setup({ module: "gov", fromHeight: 1, marker: 10, syncCheckpoints: [11], syncCheckpointsUnderLock: [12] });

    await runner.start();

    expect(commits).toEqual([]);
    expect(tails.map(tail => [tail.nextHeight, tail.loadedHeights])).toEqual([[11, [11, 12]]]);
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "REPLAY_COMPLETED", module: "gov", handoffHeight: 12 }));
  });

  it("catches up again when sync ran past the tail bound before the lock was taken", async () => {
    const { runner, commits, tails } = setup({
      module: "gov",
      fromHeight: 1,
      marker: 10,
      syncCheckpoints: [20, 20, 100],
      syncCheckpointsUnderLock: [100]
    });

    await runner.start();

    expect(commits.map(commit => [commit.heights[0], commit.heights.at(-1)])).toEqual([[11, 100]]);
    expect(tails.map(tail => [tail.nextHeight, tail.refused ?? false])).toEqual([
      [11, true],
      [101, false]
    ]);
  });

  it("waits a poll interval while sync is still below the replayed height", async () => {
    const { runner, tails } = setup({ module: "bme", fromHeight: 1, marker: 10, syncCheckpoints: [5, 5, 10], pollIntervalMs: 40 });
    const startedAt = performance.now();

    await runner.start();

    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(35);
    expect(tails.map(tail => [tail.nextHeight, tail.loadedHeights])).toEqual([[11, []]]);
  });

  it("follows the sync checkpoint when sync starts during a fixed-end replay", async () => {
    const { runner, commits, tails, logger } = setup({
      module: "provider",
      fromHeight: 1,
      toHeight: 120,
      batchSize: 60,
      syncCheckpoints: [undefined, undefined, undefined, 125]
    });

    await runner.start();

    expect(commits.map(commit => [commit.heights[0], commit.heights.at(-1)])).toEqual([
      [1, 60],
      [61, 120]
    ]);
    expect(tails.map(tail => [tail.nextHeight, tail.endWithoutSync, tail.loadedHeights])).toEqual([[121, 120, [121, 122, 123, 124, 125]]]);
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "REPLAY_COMPLETED", module: "provider", handoffHeight: 125 }));
  });

  it("retries a checkpoint read that fails transiently instead of aborting the replay", async () => {
    const { runner, tails, logger } = setup({ module: "provider", fromHeight: 1, toHeight: 2, batchSize: 2, failCheckpointReadsOnce: true });

    await runner.start();

    expect(tails.map(tail => tail.loadedHeights)).toEqual([[1, 2]]);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "REPLAY_CHECKPOINT_READ_RETRY" }));
  });

  it("hands off without loading blocks when the replay already stands at the sync checkpoint", async () => {
    const { runner, tails, pool } = setup({ module: "bme", fromHeight: 1, marker: 10, syncCheckpoints: [10] });

    await runner.start();

    expect(tails).toEqual([
      { stream: "replay:bme", modules: ["bme"], nextHeight: 11, endWithoutSync: undefined, maxBlocks: MAX_HANDOFF_TAIL_BLOCKS, loadedHeights: [] }
    ]);
    expect(pool.getBlock).not.toHaveBeenCalled();
  });

  it("retries a catch-up batch whose commit fails transiently", async () => {
    const { runner, committer, commits, logger } = setup({ module: "gov", fromHeight: 1, marker: 10, syncCheckpoints: [70], batchSize: 60 });
    committer.commitBatch.mockRejectedValueOnce(new Error("connection reset"));

    await runner.start();

    expect(commits.map(commit => [commit.heights[0], commit.heights.at(-1)])).toEqual([[11, 70]]);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "REPLAY_COMMIT_RETRY", height: 70 }));
  });

  it("waits out another process's index restore without spending commit retries", async () => {
    const { runner, committer, commits, logger } = setup({
      module: "gov",
      fromHeight: 1,
      marker: 10,
      syncCheckpoints: [70],
      batchSize: 60,
      indexRestoreRunning: true
    });
    committer.commitBatch.mockRejectedValueOnce(Object.assign(new Error("canceling statement due to lock timeout"), { cause: { code: "55P03" } }));

    await runner.start();

    expect(commits.map(commit => [commit.heights[0], commit.heights.at(-1)])).toEqual([[11, 70]]);
    expect(logger.warn).toHaveBeenCalledWith({ event: "WRITER_WAITING_FOR_INDEX_RESTORE", retryEvent: "REPLAY_COMMIT_RETRY", height: 70 });
    expect(logger.warn).not.toHaveBeenCalledWith(expect.objectContaining({ event: "REPLAY_COMMIT_RETRY" }));
  });

  it("retries a tail that fails transiently and verifies it from the same block again", async () => {
    const { runner, committer, tails, logger } = setup({ module: "gov", fromHeight: 1, marker: 10, syncCheckpoints: [12], previousBlockHash: "hash-10" });
    committer.commitHandoffTail.mockImplementationOnce(async tail => {
      await tail.loadBlocks(11, 12);
      throw new Error("connection reset");
    });

    await runner.start();

    expect(tails.map(tail => tail.loadedHeights)).toEqual([[11, 12]]);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "REPLAY_HANDOFF_RETRY", height: 10 }));
  });

  it("halts when the tail's first block does not follow the last replayed block", async () => {
    const { runner, logger } = setup({ module: "gov", fromHeight: 1, marker: 10, syncCheckpoints: [12], previousBlockHash: "another-chain" });

    await expect(runner.start()).rejects.toThrow("Parent hash mismatch at height 11; halting replay");
    expect(logger.error).toHaveBeenCalledWith({
      event: "REPLAY_CONTINUITY_BROKEN",
      height: 11,
      expectedParentHash: Buffer.from("another-chain").toString("hex"),
      actualParentHash: Buffer.from("hash-10").toString("hex")
    });
  });

  it("halts when a block inside the tail does not follow the one before it", async () => {
    const { runner } = setup({ module: "gov", fromHeight: 1, marker: 10, syncCheckpoints: [13], brokenParentAt: 12 });

    await expect(runner.start()).rejects.toThrow("Parent hash mismatch at height 12; halting replay");
  });

  it("halts a catch-up batch whose block does not follow the one before it", async () => {
    const { runner, commits } = setup({ module: "gov", fromHeight: 1, marker: 10, syncCheckpoints: [200], brokenParentAt: 12, batchSize: 1 });

    await expect(runner.start()).rejects.toThrow("Parent hash mismatch at height 12; halting replay");
    expect(commits.map(commit => commit.heights)).toEqual([[11]]);
  });

  it("seeds genesis for a balance replay when the import is enabled", async () => {
    const { runner, genesisImport, committer } = setup({ module: "balance", fromHeight: 1, toHeight: 2, reset: true, genesisImportEnabled: true });

    await runner.start();

    expect(genesisImport.ensureSeeded).toHaveBeenCalledWith(1);
    expect(genesisImport.ensureSeeded.mock.invocationCallOrder[0]).toBeLessThan(committer.commitHandoffTail.mock.invocationCallOrder[0]);
  });

  it("does not seed genesis for another module's replay", async () => {
    const { runner, genesisImport } = setup({ module: "gov", fromHeight: 1, toHeight: 2, genesisImportEnabled: true });

    await runner.start();

    expect(genesisImport.ensureSeeded).not.toHaveBeenCalled();
    expect(genesisImport.seedValidatorPowers).not.toHaveBeenCalled();
  });

  it.each([
    [true, [[1]]],
    [false, []]
  ])("seeds the starting voting powers for a staking replay only with the import enabled (%s)", async (genesisImportEnabled, expected) => {
    const { runner, genesisImport } = setup({ module: "staking", fromHeight: 1, toHeight: 2, genesisImportEnabled });

    await runner.start();

    expect(genesisImport.seedValidatorPowers.mock.calls).toEqual(expected);
    expect(genesisImport.ensureSeeded).not.toHaveBeenCalled();
  });

  it("rejects with RunnerInterruptedError when stopped before the handoff", async () => {
    const { runner, committer, tails } = setup({ module: "gov", fromHeight: 1, toHeight: 200, batchSize: 2 });
    committer.commitBatch.mockImplementationOnce(async () => {
      await runner.dispose();
      return { modulesSkipped: [] };
    });

    await expect(runner.start()).rejects.toThrow(RunnerInterruptedError);
    expect(tails).toEqual([]);
  });

  it("rejects with RunnerInterruptedError when stopped while the tail fails", async () => {
    const { runner, committer } = setup({ module: "gov", fromHeight: 1, marker: 10, syncCheckpoints: [12] });
    committer.commitHandoffTail.mockImplementationOnce(async () => {
      await runner.dispose();
      throw new Error("connection ended");
    });

    await expect(runner.start()).rejects.toThrow(RunnerInterruptedError);
  });

  function renderSql(query: unknown) {
    return new PgDialect().sqlToQuery(query as SQL);
  }

  function setup(input: {
    module: ReplayableModule;
    fromHeight: number;
    toHeight?: number;
    batchSize?: number;
    reset?: boolean;
    marker?: number;
    storedBlockBelowStart?: number;
    syncCheckpoints?: (number | undefined)[];
    syncCheckpointsUnderLock?: number[];
    genesisImportEnabled?: boolean;
    failCheckpointReadsOnce?: boolean;
    pollIntervalMs?: number;
    previousBlockHash?: string;
    brokenParentAt?: number;
    indexRestoreRunning?: boolean;
  }) {
    const config = envSchema.parse({
      POSTGRES_DB_URI: "postgres://unit:unit@localhost:5432/unit",
      INDEXER_ROLE: "backfill",
      BACKFILL_MODULE: input.module,
      BACKFILL_FROM_HEIGHT: String(input.fromHeight),
      BACKFILL_TO_HEIGHT: input.toHeight === undefined ? "" : String(input.toHeight),
      BACKFILL_BATCH_SIZE: String(input.batchSize ?? 200),
      BACKFILL_CONCURRENCY: "4",
      BACKFILL_RESET_MODULE: input.reset ? "true" : "false",
      GENESIS_IMPORT: input.genesisImportEnabled ? "true" : "false",
      SYNC_POLL_INTERVAL_MS: String(input.pollIntervalMs ?? 1)
    });

    const executed: unknown[] = [];
    const markerUpserts: Array<{ table: unknown; rows: unknown }> = [];
    const moduleReset = mock<ModuleResetService>();
    moduleReset.reset.mockResolvedValue(undefined);
    const syncCheckpoints = [...(input.syncCheckpoints ?? [])];
    const syncCheckpointsUnderLock = [...(input.syncCheckpointsUnderLock ?? [])];
    let markerHeight = input.marker;
    let lastReadSyncCheckpoint: number | undefined;

    const readSyncCheckpoint = () => {
      lastReadSyncCheckpoint = syncCheckpoints.length > 1 ? syncCheckpoints.shift() : syncCheckpoints[0];
      return lastReadSyncCheckpoint;
    };
    let checkpointReadsToFail = input.failCheckpointReadsOnce ? 1 : 0;
    const dbFake = {
      select: () => ({
        from: (table: unknown) => ({
          where: (where: unknown) => {
            if (table !== IndexerState) {
              return Object.assign(Promise.resolve(input.previousBlockHash ? [{ hash: Buffer.from(input.previousBlockHash) }] : []), {
                limit: () => Promise.resolve(input.storedBlockBelowStart === undefined ? [] : [{ height: input.storedBlockBelowStart }])
              });
            }
            if (checkpointReadsToFail > 0) {
              checkpointReadsToFail--;
              return Promise.reject(new Error("connection reset"));
            }
            const { params } = renderSql(where);
            if (params.includes(`replay:${input.module}`)) {
              return Promise.resolve(markerHeight === undefined ? [] : [{ stream: `replay:${input.module}`, lastHeight: markerHeight }]);
            }
            const syncCheckpoint = readSyncCheckpoint();
            return Promise.resolve(syncCheckpoint === undefined ? [] : [{ stream: "sync", lastHeight: syncCheckpoint }]);
          }
        })
      }),
      insert: (table: unknown) => ({
        values: (rows: { lastHeight: number }) => ({
          onConflictDoUpdate: () => {
            markerUpserts.push({ table, rows });
            markerHeight = rows.lastHeight;
            return Promise.resolve();
          }
        })
      }),
      execute: (query: unknown) => {
        if (renderSql(query).sql.includes("pg_locks")) {
          return Promise.resolve([{ running: input.indexRestoreRunning ?? false }]);
        }
        executed.push(query);
        resetCallsPerLock.push(moduleReset.reset.mock.calls.length);
        return Promise.resolve([]);
      },
      transaction: (callback: (tx: unknown) => Promise<unknown>) => callback(dbFake)
    };
    const resetCallsPerLock: number[] = [];

    const pool = mock<RpcClientPool>();
    pool.getTipHeight.mockResolvedValue(1_000);
    pool.getBlock.mockImplementation(
      async height =>
        ({ block_id: { hash: `h${height}` }, block: { header: { height: String(height), last_block_id: { hash: `h${height - 1}` } } } }) as RpcBlockResult
    );
    pool.getBlockResults.mockResolvedValue({ height: "0", txs_results: null });

    const decoder = mock<BlockDecoderService>();
    decoder.decode.mockImplementation(block => {
      const decoded = buildDecodedBlock(parseInt(block.block.header.height));
      return decoded.height === input.brokenParentAt ? { ...decoded, parentHash: Buffer.from("fork") } : decoded;
    });

    const archive = mock<BlockArchiveService>();
    archive.isEnabled.mockReturnValue(false);

    const commits: Array<{ heights: number[]; options: CommitOptions }> = [];
    const committer = mock<BlockCommitterService>();
    committer.commitBatch.mockImplementation(async (blocks, options) => {
      commits.push({ heights: blocks.map(block => block.height), options });
      return { modulesSkipped: [] };
    });

    const tails: Array<Omit<HandoffTailInput, "loadBlocks" | "modules"> & { modules: string[]; loadedHeights: number[]; refused?: boolean }> = [];
    committer.commitHandoffTail.mockImplementation(async ({ loadBlocks, modules, ...tail }) => {
      const lastReplayedHeight = tail.nextHeight - 1;
      const tailEnd = syncCheckpointsUnderLock.shift() ?? lastReadSyncCheckpoint ?? tail.endWithoutSync ?? lastReplayedHeight;
      if (tailEnd < lastReplayedHeight || tailEnd - lastReplayedHeight > tail.maxBlocks) {
        tails.push({ ...tail, modules: [...modules], loadedHeights: [], refused: true });
        return { completed: false, lastReplayedHeight };
      }
      const loaded = tailEnd > lastReplayedHeight ? await loadBlocks(tail.nextHeight, tailEnd) : [];
      tails.push({ ...tail, modules: [...modules], loadedHeights: loaded.map(block => block.height) });
      return { completed: true, lastReplayedHeight: tailEnd };
    });

    const genesisImport = mock<GenesisImportService>();
    genesisImport.ensureSeeded.mockResolvedValue(undefined);
    const logger = mock<LoggerService>();

    const runner = new ModuleReplayRunnerService(
      dbFake as unknown as ChainDatabase,
      pool,
      decoder,
      committer,
      archive,
      genesisImport,
      moduleReset,
      config,
      logger
    );

    return {
      runner,
      pool,
      committer,
      commits,
      tails,
      genesisImport,
      moduleReset,
      logger,
      executed,
      markerUpserts,
      resetCallsAtFirstLock: () => resetCallsPerLock[0]
    };
  }

  function buildDecodedBlock(height: number): DecodedBlock {
    return {
      height,
      datetime: new Date("2026-08-11T00:00:00Z"),
      hash: Buffer.from(`hash-${height}`),
      parentHash: Buffer.from(`hash-${height - 1}`),
      proposerAddress: "PROPOSER",
      transactions: [],
      blockEvents: [],
      explorerBlockEvents: [],
      validatorPowers: [],
      lastCommit: null
    };
  }
});
