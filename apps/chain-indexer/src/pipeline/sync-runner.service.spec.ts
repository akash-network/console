import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { LeasesClosedHeightReconciler } from "@src/akash/leases-closed-height-reconciler.service";
import type { BlockArchiveService } from "@src/archive/block-archive.service";
import { envSchema } from "@src/config/env.config";
import type { DeferredIndexService } from "@src/db/deferred-index.service";
import { Blocks, IndexerState } from "@src/db/schema";
import type { GenesisImportService } from "@src/genesis/genesis-import.service";
import type { BlockCommitterService } from "@src/pipeline/block-committer.service";
import type { BlockDecoderService } from "@src/pipeline/block-decoder.service";
import type { DecodedBlock } from "@src/pipeline/decoded-block";
import type { SyncLagMetrics } from "@src/pipeline/sync-lag-metrics";
import type { SyncLiveness } from "@src/pipeline/sync-liveness";
import { SyncRunnerService } from "@src/pipeline/sync-runner.service";
import type { ChainDatabase } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import { NoOtherRpcNodeError, type RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import type { RpcBlockResult } from "@src/rpc/rpc-types";
import type { StakingSnapshotService } from "@src/staking/staking-snapshot.service";

describe(SyncRunnerService.name, () => {
  it("stages every synced block in the archive with its raw payloads", async () => {
    const { runner, archive } = setup({ tipHeight: 3 });

    await runner.start();

    expect(archive.putVerifiedStagedBlock).toHaveBeenCalledTimes(3);
    expect(archive.putVerifiedStagedBlock).toHaveBeenNthCalledWith(2, {
      height: 2,
      block: expect.objectContaining({ block: expect.objectContaining({ header: expect.objectContaining({ height: "2" }) }) }),
      block_results: expect.objectContaining({ height: "2" })
    });
  });

  it("records the chain tip and every committed block for the lag metrics", async () => {
    const { runner, lag } = setup({ tipHeight: 2 });

    await runner.start();

    expect(lag.recordTip).toHaveBeenCalledWith(2);
    expect(lag.recordCommitted.mock.calls).toEqual([
      [1, new Date("2026-08-12T00:00:00Z")],
      [2, new Date("2026-08-12T00:00:00Z")]
    ]);
  });

  it("records the checkpoint block at startup so a sync that never commits still reports its lag", async () => {
    const { runner, lag } = setup({ tipHeight: 11, checkpointHeight: 10 });

    await runner.start();

    expect(lag.recordCommitted.mock.calls[0]).toEqual([10, new Date("2026-08-11T23:59:54Z")]);
  });

  it("archives a block before committing it", async () => {
    const { runner, archive, committer } = setup({ tipHeight: 1 });

    await runner.start();

    expect(archive.putVerifiedStagedBlock.mock.invocationCallOrder[0]).toBeLessThan(committer.commit.mock.invocationCallOrder[0]);
  });

  it("logs the archive state once at startup", async () => {
    const { runner, archive } = setup({ tipHeight: 1 });

    await runner.start();

    expect(archive.logState).toHaveBeenCalledTimes(1);
  });

  it("restores indexes a backfill left deferred before committing any block", async () => {
    const { runner, committer, deferredIndexes } = setup({ tipHeight: 1 });
    deferredIndexes.restore.mockResolvedValue(["transactions_hash_idx"]);

    await runner.start();

    expect(deferredIndexes.restore.mock.invocationCallOrder[0]).toBeLessThan(committer.commit.mock.invocationCallOrder[0]);
  });

  it("repairs the legacy lease close a writer without the column left behind before committing any block", async () => {
    const { runner, committer, leasesClosedHeight } = setup({ tipHeight: 1 });

    await runner.start();

    expect(leasesClosedHeight.reconcile.mock.invocationCallOrder[0]).toBeLessThan(committer.commit.mock.invocationCallOrder[0]);
  });

  it("rejects after exhausting retries when the archive stays unavailable and never commits", async () => {
    vi.useFakeTimers();

    try {
      const { runner, committer } = setup({ tipHeight: 1, archiveFailure: new Error("gcs down") });

      const started = runner.start();
      started.catch(() => undefined);
      await vi.runAllTimersAsync();

      await expect(started).rejects.toThrow("gcs down");
      expect(committer.commit).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  describe("chain continuity", () => {
    it("checks a block against the last committed one before archiving it", async () => {
      const { runner, archive, committer } = setup({ tipHeight: 2, brokenParentAtHeight: 2 });

      await expect(runner.start()).rejects.toThrow("Parent hash mismatch at height 2; halting sync");
      expect(archive.putVerifiedStagedBlock.mock.calls.map(([record]) => record.height)).toEqual([1]);
      expect(committer.commit).toHaveBeenCalledTimes(1);
    });

    it("commits a block that carries no parent hash without asking another node", async () => {
      const { runner, committer, pool } = setup({ tipHeight: 2, parentHashFromNode: { "node-a": { 2: "" } } });

      await runner.start();

      expect(committer.commit).toHaveBeenCalledTimes(2);
      expect(pool.getSourcedBlock).not.toHaveBeenCalledWith(2, { excludeNode: "node-a" });
    });

    it("refetches a block that does not chain on from a different node and commits that node's copy", async () => {
      const { runner, archive, committer, logger, pool } = setup({ tipHeight: 2, parentHashFromNode: { "node-a": { 2: "forked" } } });

      await runner.start();

      expect(pool.getSourcedBlock).toHaveBeenCalledWith(2, { excludeNode: "node-a" });
      expect(pool.getBlockResults).toHaveBeenCalledWith(2, { excludeNode: "node-a" });
      expect(committer.commit).toHaveBeenLastCalledWith(expect.objectContaining({ height: 2, parentHash: Buffer.from("hash-1") }));
      expect(archive.putVerifiedStagedBlock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          height: 2,
          block: expect.objectContaining({
            block: expect.objectContaining({ header: expect.objectContaining({ last_block_id: { hash: upperHex("hash-1") } }) })
          })
        })
      );
      expect(logger.error).toHaveBeenCalledWith({
        event: "CHAIN_CONTINUITY_NODE_DISAGREED",
        height: 2,
        node: "node-a",
        confirmingNode: "node-b",
        rejectedParentHash: Buffer.from("forked").toString("hex"),
        expectedParentHash: Buffer.from("hash-1").toString("hex")
      });
    });

    it("halts when a second node serves the same conflicting parent, naming both nodes", async () => {
      const { runner, archive, committer, logger } = setup({
        tipHeight: 2,
        parentHashFromNode: { "node-a": { 2: "forked" }, "node-b": { 2: "forked" } }
      });

      await expect(runner.start()).rejects.toThrow("Parent hash mismatch at height 2; halting sync");
      expect(committer.commit).toHaveBeenCalledTimes(1);
      expect(archive.putVerifiedStagedBlock).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith({
        event: "CHAIN_CONTINUITY_BROKEN",
        height: 2,
        nodes: ["node-a", "node-b"],
        expectedParentHash: Buffer.from("hash-1").toString("hex"),
        actualParentHash: Buffer.from("forked").toString("hex")
      });
    });

    it("halts on the one node's answer when no other node is configured", async () => {
      const { runner, committer, logger } = setup({ tipHeight: 2, singleNode: true, parentHashFromNode: { "node-a": { 2: "forked" } } });

      await expect(runner.start()).rejects.toThrow("Parent hash mismatch at height 2; halting sync");
      expect(committer.commit).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "CHAIN_CONTINUITY_BROKEN", nodes: ["node-a"] }));
    });

    it("retries the height when the two nodes disagree with each other as well as with the committed chain", async () => {
      vi.useFakeTimers();

      try {
        const { runner, committer, pool, logger } = setup({ tipHeight: 2 });
        let secondNodeAnswers = 0;
        pool.getSourcedBlock.mockImplementation(async (height, options) => {
          if (height === 2 && options?.excludeNode) {
            secondNodeAnswers += 1;
            return { result: buildRpcBlock(2, secondNodeAnswers === 1 ? "other-fork" : "hash-1"), node: "node-b" };
          }
          return { result: buildRpcBlock(height, height === 2 ? "forked" : `hash-${height - 1}`), node: "node-a" };
        });

        const started = runner.start();
        await vi.runAllTimersAsync();
        await started;

        expect(secondNodeAnswers).toBe(2);
        expect(logger.warn).toHaveBeenCalledWith(
          expect.objectContaining({
            event: "SYNC_BLOCK_RETRY",
            height: 2,
            error: new Error("RPC nodes node-a and node-b disagree on the parent of height 2; refetching")
          })
        );
        expect(committer.commit).toHaveBeenLastCalledWith(expect.objectContaining({ height: 2, parentHash: Buffer.from("hash-1") }));
      } finally {
        vi.useRealTimers();
      }
    });

    it("lets a transport failure of the refetch be retried rather than halting", async () => {
      vi.useFakeTimers();

      try {
        const { runner, committer, pool } = setup({ tipHeight: 2, parentHashFromNode: { "node-a": { 2: "forked" } } });
        const answer = pool.getSourcedBlock.getMockImplementation()!;
        let refetches = 0;
        pool.getSourcedBlock.mockImplementation(async (height, options) => {
          if (options?.excludeNode) {
            refetches += 1;
            if (refetches === 1) {
              throw new Error("node-b timed out");
            }
          }
          return answer(height, options);
        });

        const started = runner.start();
        await vi.runAllTimersAsync();
        await started;

        expect(refetches).toBe(2);
        expect(committer.commit).toHaveBeenLastCalledWith(expect.objectContaining({ height: 2 }));
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("lag metrics while a block keeps failing", () => {
    it("keeps refreshing the chain tip on the configured interval", async () => {
      vi.useFakeTimers();

      try {
        const { runner, committer, pool, lag } = setup({ tipHeight: 3, tipRefreshIntervalMs: 1_000 });
        committer.commit.mockRejectedValue(new Error("canceling statement due to lock timeout"));
        pool.getTipHeight.mockResolvedValueOnce(3).mockResolvedValue(9);

        const started = runner.start();
        started.catch(() => undefined);
        await vi.advanceTimersByTimeAsync(1_000);

        expect(lag.recordTip.mock.calls).toEqual([[3], [9]]);
        await runner.dispose();
        await vi.runAllTimersAsync();
        await started;
      } finally {
        vi.useRealTimers();
      }
    });

    it("stops refreshing the tip once sync has stopped", async () => {
      vi.useFakeTimers();

      try {
        const { runner, pool } = setup({ tipHeight: 1, tipRefreshIntervalMs: 1_000 });

        await runner.start();
        await vi.advanceTimersByTimeAsync(5_000);

        expect(pool.getTipHeight).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("keeps the last tip and logs at debug when a refresh fails", async () => {
      vi.useFakeTimers();

      try {
        const { runner, committer, pool, lag, logger } = setup({ tipHeight: 3, tipRefreshIntervalMs: 1_000 });
        committer.commit.mockRejectedValue(new Error("lock timeout"));
        const failure = new Error("rpc down");
        pool.getTipHeight.mockResolvedValueOnce(3).mockRejectedValue(failure);

        const started = runner.start();
        started.catch(() => undefined);
        await vi.advanceTimersByTimeAsync(1_000);

        expect(lag.recordTip.mock.calls).toEqual([[3]]);
        expect(logger.debug).toHaveBeenCalledWith({ event: "SYNC_TIP_REFRESH_FAILED", error: failure });
        await runner.dispose();
        await vi.runAllTimersAsync();
        await started;
      } finally {
        vi.useRealTimers();
      }
    });

    it("never runs two tip refreshes at once", async () => {
      vi.useFakeTimers();

      try {
        const { runner, committer, pool } = setup({ tipHeight: 3, tipRefreshIntervalMs: 1_000 });
        committer.commit.mockRejectedValue(new Error("lock timeout"));
        let answerRefresh: (height: number) => void = () => undefined;
        pool.getTipHeight.mockResolvedValueOnce(3).mockImplementation(() => new Promise(resolve => (answerRefresh = resolve)));

        const started = runner.start();
        started.catch(() => undefined);
        await vi.advanceTimersByTimeAsync(3_000);

        expect(pool.getTipHeight).toHaveBeenCalledTimes(2);
        answerRefresh(9);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(pool.getTipHeight).toHaveBeenCalledTimes(3);
        await runner.dispose();
        answerRefresh(9);
        await vi.runAllTimersAsync();
        await started;
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("liveness", () => {
    it("records progress once the sync loop starts, after deferred indexes are restored", async () => {
      const { runner, liveness, deferredIndexes } = setup({ tipHeight: 1 });

      await runner.start();

      expect(deferredIndexes.restore.mock.invocationCallOrder[0]).toBeLessThan(liveness.recordProgress.mock.invocationCallOrder[0]);
    });

    it("records progress for every committed block", async () => {
      const { runner, liveness } = setup({ tipHeight: 3 });

      await runner.start();

      expect(liveness.recordProgress).toHaveBeenCalledTimes(4);
    });

    it("records progress for each poll that finds sync at the tip", async () => {
      const { runner, liveness, pool } = setup({ tipHeight: 0, pollIntervalMs: 1 });
      let tipCalls = 0;
      pool.getTipHeight.mockImplementation(async () => {
        tipCalls += 1;
        if (tipCalls >= 3) {
          await runner.dispose();
        }
        return 0;
      });

      await runner.start();

      expect(liveness.recordProgress).toHaveBeenCalledTimes(4);
    });

    it("counts waiting out another process's index restore as progress, without spending retries", async () => {
      vi.useFakeTimers();

      try {
        const { runner, committer, liveness, logger } = setup({ tipHeight: 1, indexRestoreRunning: true });
        const stopAfterCommit = committer.commit.getMockImplementation()!;
        committer.commit.mockRejectedValueOnce(Object.assign(new Error("canceling statement due to lock timeout"), { cause: { code: "55P03" } }));
        committer.commit.mockImplementation(stopAfterCommit);

        const started = runner.start();
        await vi.runAllTimersAsync();
        await started;

        expect(liveness.recordProgress).toHaveBeenCalledTimes(3);
        expect(logger.warn).toHaveBeenCalledWith({ event: "WRITER_WAITING_FOR_INDEX_RESTORE", retryEvent: "SYNC_BLOCK_RETRY", height: 1 });
        expect(logger.warn).not.toHaveBeenCalledWith(expect.objectContaining({ event: "SYNC_BLOCK_RETRY" }));
      } finally {
        vi.useRealTimers();
      }
    });

    it("records no progress while a block keeps failing", async () => {
      vi.useFakeTimers();

      try {
        const { runner, committer, liveness } = setup({ tipHeight: 1 });
        committer.commit.mockRejectedValue(new Error("lock timeout"));

        const started = runner.start();
        started.catch(() => undefined);
        await vi.runAllTimersAsync();

        await expect(started).rejects.toThrow("lock timeout");
        expect(liveness.recordProgress).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("when the archive is disabled", () => {
    it("syncs without touching the archive and logs the disabled state", async () => {
      const { runner, archive, committer } = setup({ tipHeight: 2, archiveEnabled: false });

      await runner.start();

      expect(committer.commit).toHaveBeenCalledTimes(2);
      expect(archive.putVerifiedStagedBlock).not.toHaveBeenCalled();
      expect(archive.logState).toHaveBeenCalledTimes(1);
    });
  });

  it("starts from the chain tip when no checkpoint or start height is configured", async () => {
    const { runner, committer } = setup({ tipHeight: 4, omitStartHeight: true });

    await runner.start();

    expect(committer.commit).toHaveBeenCalledTimes(1);
    expect(committer.commit).toHaveBeenCalledWith(expect.objectContaining({ height: 4 }));
  });

  describe("genesis import", () => {
    it("runs the genesis import at the fresh start height when enabled", async () => {
      const { runner, genesisImport } = setup({ tipHeight: 1, genesisImportEnabled: true });

      await runner.start();

      expect(genesisImport.ensureSeeded).toHaveBeenCalledWith(1);
    });

    it("does not run the genesis import when disabled", async () => {
      const { runner, genesisImport } = setup({ tipHeight: 1 });

      await runner.start();

      expect(genesisImport.ensureSeeded).not.toHaveBeenCalled();
    });

    it("does not run the genesis import when resuming from a checkpoint", async () => {
      const { runner, genesisImport } = setup({ tipHeight: 2, genesisImportEnabled: true, checkpointHeight: 1 });

      await runner.start();

      expect(genesisImport.ensureSeeded).not.toHaveBeenCalled();
    });

    it("halts before syncing when the genesis guard rejects a mid-chain start", async () => {
      const { runner, genesisImport, committer } = setup({ tipHeight: 1, genesisImportEnabled: true });
      genesisImport.ensureSeeded.mockRejectedValue(new Error("mid-chain"));

      await expect(runner.start()).rejects.toThrow("mid-chain");
      expect(committer.commit).not.toHaveBeenCalled();
    });

    it("warns when genesis import is enabled on resume but genesis was never seeded", async () => {
      const { runner, genesisImport, logger } = setup({ tipHeight: 2, genesisImportEnabled: true, checkpointHeight: 1 });
      genesisImport.hasSeeded.mockResolvedValue(false);

      await runner.start();

      expect(genesisImport.ensureSeeded).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "GENESIS_IMPORT_SKIPPED_RESUMED_WITHOUT_MARKER" }));
    });

    it("does not warn when resuming an indexer that already seeded genesis", async () => {
      const { runner, genesisImport, logger } = setup({ tipHeight: 2, genesisImportEnabled: true, checkpointHeight: 1 });
      genesisImport.hasSeeded.mockResolvedValue(true);

      await runner.start();

      expect(logger.warn).not.toHaveBeenCalledWith(expect.objectContaining({ event: "GENESIS_IMPORT_SKIPPED_RESUMED_WITHOUT_MARKER" }));
    });
  });

  describe("fresh start above a backfilled range", () => {
    it("verifies the first block against the block a backfill left just below the start height", async () => {
      const { runner, committer } = setup({ tipHeight: 1_000, startHeight: 1_000, previousBlockHash: Buffer.from("hash-999"), brokenParentAtHeight: 1_000 });

      await expect(runner.start()).rejects.toThrow("Parent hash mismatch at height 1000; halting sync");
      expect(committer.commit).not.toHaveBeenCalled();
    });

    it("commits the first block when it chains onto the backfilled block below it", async () => {
      const { runner, committer } = setup({ tipHeight: 1_000, startHeight: 1_000, previousBlockHash: Buffer.from("hash-999") });

      await runner.start();

      expect(committer.commit).toHaveBeenCalledTimes(1);
    });
  });

  describe("staking snapshot", () => {
    it("snapshots at the observed tip after catching up, not only once ahead of the tip", async () => {
      const { runner, stakingSnapshot, committer } = setup({ tipHeight: 3, stopOn: "snapshot" });

      await runner.start();

      expect(committer.commit).toHaveBeenCalledTimes(3);
      expect(stakingSnapshot.snapshot).toHaveBeenCalledTimes(1);
      expect(stakingSnapshot.snapshot).toHaveBeenCalledWith(3, expect.any(Function));
    });

    it("chases a moving tip without waiting out the poll interval", async () => {
      const { runner, pool, committer } = setup({ tipHeight: 1, pollIntervalMs: 60_000 });
      let tipCalls = 0;
      pool.getTipHeight.mockImplementation(async () => {
        tipCalls += 1;
        return tipCalls === 1 ? 1 : 2;
      });
      committer.commit.mockImplementation(async decoded => {
        if (decoded.height >= 2) {
          await runner.dispose();
        }
      });

      await runner.start();

      expect(committer.commit).toHaveBeenCalledTimes(2);
    });

    it("keeps syncing when a staking snapshot fails", async () => {
      const { runner, stakingSnapshot, committer, pool } = setup({ tipHeight: 1, pollIntervalMs: 1 });
      stakingSnapshot.snapshot.mockRejectedValueOnce(new Error("abci down"));
      let tipCalls = 0;
      pool.getTipHeight.mockImplementation(async () => {
        tipCalls += 1;
        return tipCalls === 1 ? 1 : 2;
      });
      committer.commit.mockImplementation(async decoded => {
        if (decoded.height >= 2) {
          await runner.dispose();
        }
      });

      await runner.start();

      expect(committer.commit).toHaveBeenCalledTimes(2);
      expect(stakingSnapshot.snapshot).toHaveBeenCalled();
    });

    it("keeps committing new blocks while a staking snapshot is still running", async () => {
      const { runner, stakingSnapshot, committer, pool } = setup({ tipHeight: 1, pollIntervalMs: 1 });
      let finishSnapshot = () => {};
      stakingSnapshot.snapshot.mockImplementation(() => new Promise<void>(resolve => (finishSnapshot = resolve)));
      pool.getTipHeight.mockResolvedValueOnce(1).mockResolvedValue(3);
      committer.commit.mockImplementation(async decoded => {
        if (decoded.height >= 3) {
          await runner.dispose();
          finishSnapshot();
        }
      });

      await runner.start();

      expect(committer.commit.mock.calls.map(([decoded]) => decoded.height)).toEqual([1, 2, 3]);
    });

    it("retries a failed snapshot at the same head on a later poll", async () => {
      const { runner, stakingSnapshot } = setup({ tipHeight: 1, pollIntervalMs: 1, stopOn: "snapshot" });
      stakingSnapshot.snapshot.mockRejectedValueOnce(new Error("abci down"));

      await runner.start();

      expect(stakingSnapshot.snapshot.mock.calls.map(([height]) => height)).toEqual([1, 1]);
    });

    it("never snapshots when staking snapshots are disabled", async () => {
      const { runner, stakingSnapshot, pool, committer } = setup({ tipHeight: 1, pollIntervalMs: 1, stakingSnapshotEnabled: false });
      pool.getTipHeight.mockResolvedValueOnce(1).mockResolvedValueOnce(1).mockResolvedValue(2);
      committer.commit.mockImplementation(async decoded => {
        if (decoded.height >= 2) {
          await runner.dispose();
        }
      });

      await runner.start();

      expect(stakingSnapshot.snapshot).not.toHaveBeenCalled();
    });

    it("does not snapshot before the first block is synced", async () => {
      const { runner, stakingSnapshot, pool } = setup({ tipHeight: 0, pollIntervalMs: 1 });
      let tipCalls = 0;
      pool.getTipHeight.mockImplementation(async () => {
        tipCalls += 1;
        if (tipCalls >= 3) {
          await runner.dispose();
        }
        return 0;
      });

      await runner.start();

      expect(stakingSnapshot.snapshot).not.toHaveBeenCalled();
    });

    it("starts no second snapshot while one is still running", async () => {
      const { runner, stakingSnapshot, committer, pool } = setup({ tipHeight: 1, pollIntervalMs: 1 });
      let finishSnapshot = () => {};
      stakingSnapshot.snapshot.mockImplementation(() => new Promise<void>(resolve => (finishSnapshot = resolve)));
      pool.getTipHeight.mockResolvedValueOnce(1).mockResolvedValueOnce(1).mockResolvedValueOnce(1).mockResolvedValue(2);
      committer.commit.mockImplementation(async decoded => {
        if (decoded.height >= 2) {
          await runner.dispose();
          finishSnapshot();
        }
      });

      await runner.start();

      expect(stakingSnapshot.snapshot).toHaveBeenCalledTimes(1);
    });

    it("waits for a running snapshot to stop before returning on shutdown", async () => {
      const { runner, stakingSnapshot, pool, committer } = setup({ tipHeight: 1, pollIntervalMs: 1 });
      committer.commit.mockImplementation(async decoded => {
        if (decoded.height >= 2) {
          await runner.dispose();
        }
      });
      const snapshotRun = { stopped: false };
      stakingSnapshot.snapshot.mockImplementation(async (_height, isStopped) => {
        while (!isStopped()) {
          await new Promise(resolve => setTimeout(resolve, 1));
        }
        snapshotRun.stopped = true;
      });
      pool.getTipHeight.mockResolvedValueOnce(1).mockResolvedValue(2);

      await runner.start();

      expect(snapshotRun.stopped).toBe(true);
    });

    it("stops a running snapshot when block sync halts on an error", async () => {
      const { runner, stakingSnapshot, pool, committer } = setup({ tipHeight: 1, pollIntervalMs: 1, brokenParentAtHeight: 2 });
      committer.commit.mockResolvedValue(undefined);
      const snapshotRun = { stopped: false };
      stakingSnapshot.snapshot.mockImplementation(async (_height, isStopped) => {
        while (!isStopped()) {
          await new Promise(resolve => setTimeout(resolve, 1));
        }
        snapshotRun.stopped = true;
      });
      pool.getTipHeight.mockResolvedValueOnce(1).mockResolvedValue(2);

      await expect(runner.start()).rejects.toThrow("Parent hash mismatch at height 2; halting sync");
      expect(snapshotRun.stopped).toBe(true);
    });
  });

  function setup(input: {
    tipHeight: number;
    archiveEnabled?: boolean;
    archiveFailure?: Error;
    genesisImportEnabled?: boolean;
    checkpointHeight?: number;
    omitStartHeight?: boolean;
    startHeight?: number;
    previousBlockHash?: Buffer;
    brokenParentAtHeight?: number;
    stopOn?: "commit" | "snapshot";
    pollIntervalMs?: number;
    stakingSnapshotEnabled?: boolean;
    tipRefreshIntervalMs?: number;
    parentHashFromNode?: Partial<Record<"node-a" | "node-b", Record<number, string>>>;
    singleNode?: boolean;
    indexRestoreRunning?: boolean;
  }) {
    const archiveEnabled = input.archiveEnabled ?? true;
    const stopOn = input.stopOn ?? "commit";
    const startHeight = input.startHeight ?? 1;
    const config = envSchema.parse({
      POSTGRES_DB_URI: "postgres://unit:unit@localhost:5432/unit",
      ...(input.omitStartHeight ? {} : { SYNC_START_HEIGHT: String(startHeight) }),
      ARCHIVE_BUCKET: archiveEnabled ? "raw-blocks" : "",
      ...(input.genesisImportEnabled ? { GENESIS_IMPORT: "true" } : {}),
      ...(input.pollIntervalMs !== undefined ? { SYNC_POLL_INTERVAL_MS: String(input.pollIntervalMs) } : {}),
      ...(input.stakingSnapshotEnabled === false ? { STAKING_SNAPSHOT_ENABLED: "false" } : {}),
      ...(input.tipRefreshIntervalMs !== undefined ? { SYNC_TIP_REFRESH_INTERVAL_MS: String(input.tipRefreshIntervalMs) } : {})
    });

    const dbFake = {
      execute: () => Promise.resolve([{ running: input.indexRestoreRunning ?? false }]),
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            if (table === IndexerState && input.checkpointHeight != null) {
              return Promise.resolve([{ stream: "sync", lastHeight: input.checkpointHeight }]);
            }
            if (table === Blocks && input.checkpointHeight != null) {
              return Promise.resolve([
                { height: input.checkpointHeight, hash: Buffer.from(`hash-${input.checkpointHeight}`), datetime: new Date("2026-08-11T23:59:54Z") }
              ]);
            }
            if (table === Blocks && input.previousBlockHash) {
              return Promise.resolve([{ height: startHeight - 1, hash: input.previousBlockHash, datetime: new Date("2026-08-11T23:59:54Z") }]);
            }
            return Promise.resolve([]);
          }
        })
      })
    };

    const pool = mock<RpcClientPool>();
    pool.getTipHeight.mockResolvedValue(input.tipHeight);
    pool.getSourcedBlock.mockImplementation(async (height, options) => {
      const node = options?.excludeNode ? "node-b" : "node-a";
      if (node === "node-b" && input.singleNode) {
        throw new NoOtherRpcNodeError("only node-a");
      }
      const parentHash = input.parentHashFromNode?.[node]?.[height] ?? (input.brokenParentAtHeight === height ? "bogus" : `hash-${height - 1}`);
      return { result: buildRpcBlock(height, parentHash), node };
    });
    pool.getBlockResults.mockImplementation(async height => ({ height: String(height), txs_results: null }));

    const decoder = mock<BlockDecoderService>();
    decoder.decode.mockImplementation(block => buildDecodedBlock(block));

    const archive = mock<BlockArchiveService>();
    archive.isEnabled.mockReturnValue(archiveEnabled);
    if (input.archiveFailure) {
      archive.putVerifiedStagedBlock.mockRejectedValue(input.archiveFailure);
    } else {
      archive.putVerifiedStagedBlock.mockResolvedValue(undefined);
    }

    const committer = mock<BlockCommitterService>();
    const genesisImport = mock<GenesisImportService>();
    const stakingSnapshot = mock<StakingSnapshotService>();
    const deferredIndexes = mock<DeferredIndexService>();
    deferredIndexes.restore.mockResolvedValue([]);
    const leasesClosedHeight = mock<LeasesClosedHeightReconciler>();
    leasesClosedHeight.reconcile.mockResolvedValue(0);
    const logger = mock<LoggerService>();
    const lag = mock<SyncLagMetrics>();
    const liveness = mock<SyncLiveness>();
    const runner = new SyncRunnerService(
      dbFake as unknown as ChainDatabase,
      pool,
      decoder,
      committer,
      archive,
      genesisImport,
      stakingSnapshot,
      deferredIndexes,
      leasesClosedHeight,
      lag,
      liveness,
      config,
      logger
    );
    if (stopOn === "commit") {
      committer.commit.mockImplementation(async decoded => {
        if (decoded.height >= input.tipHeight) {
          await runner.dispose();
        }
      });
    }
    if (stopOn === "snapshot") {
      stakingSnapshot.snapshot.mockImplementation(async () => {
        await runner.dispose();
      });
    }

    return { runner, archive, committer, genesisImport, stakingSnapshot, deferredIndexes, leasesClosedHeight, logger, pool, lag, liveness };
  }

  function buildRpcBlock(height: number, parentHash: string): RpcBlockResult {
    return {
      block_id: { hash: upperHex(`hash-${height}`) },
      block: {
        header: {
          height: String(height),
          time: "2026-08-12T00:00:00Z",
          proposer_address: "PROPOSER",
          last_block_id: { hash: height > 1 ? upperHex(parentHash) : "" }
        },
        data: { txs: [] }
      }
    };
  }

  function upperHex(label: string): string {
    return Buffer.from(label).toString("hex").toUpperCase();
  }

  function buildDecodedBlock(block: RpcBlockResult): DecodedBlock {
    const height = parseInt(block.block.header.height);
    const parentHash = block.block.header.last_block_id?.hash;
    return {
      height,
      datetime: new Date("2026-08-12T00:00:00Z"),
      hash: Buffer.from(block.block_id.hash, "hex"),
      parentHash: parentHash ? Buffer.from(parentHash, "hex") : null,
      proposerAddress: "PROPOSER",
      transactions: []
    };
  }
});
