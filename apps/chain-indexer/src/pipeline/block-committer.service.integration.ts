import { sql } from "drizzle-orm";
import { setTimeout as delay } from "node:timers/promises";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { IndexerState } from "@src/db/schema";
import { BlockCommitterService } from "@src/pipeline/block-committer.service";
import type { DecodedBlock } from "@src/pipeline/decoded-block";
import { REPLAY_HANDOFF_LOCK_KEY } from "@src/pipeline/modules";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

process.env.WRITER_IDLE_IN_TRANSACTION_TIMEOUT_MS = "200";

describe(BlockCommitterService.name, () => {
  it("keeps the handoff lock while the tail is loaded and removes the replay marker at the sync checkpoint", async () => {
    const { committer, db } = await setup({ syncCheckpoint: 12, replayMarker: 10 });
    const lockFreeWhileLoading: boolean[] = [];

    const result = await committer.commitHandoffTail({
      stream: "replay:gov",
      modules: new Set(["gov"]),
      nextHeight: 11,
      maxBlocks: 5,
      loadBlocks: async (fromHeight, toHeight) => {
        lockFreeWhileLoading.push(await isHandoffLockFree(db));
        return [emptyBlock(fromHeight), emptyBlock(toHeight)];
      }
    });

    expect(result).toEqual({ completed: true, lastReplayedHeight: 12 });
    expect(lockFreeWhileLoading).toEqual([false]);
    expect(await isHandoffLockFree(db)).toBe(true);
    expect(await checkpoints(db)).toEqual([{ stream: "sync", lastHeight: 12 }]);
  });

  it("hands off a tail whose load idles its transaction past the writer idle-in-transaction timeout", async () => {
    const { committer, db } = await setup({ syncCheckpoint: 12, replayMarker: 10 });

    const result = await committer.commitHandoffTail({
      stream: "replay:gov",
      modules: new Set(["gov"]),
      nextHeight: 11,
      maxBlocks: 5,
      loadBlocks: async (fromHeight, toHeight) => {
        await delay(600);
        return [emptyBlock(fromHeight), emptyBlock(toHeight)];
      }
    });

    expect(result).toEqual({ completed: true, lastReplayedHeight: 12 });
    expect(await checkpoints(db)).toEqual([{ stream: "sync", lastHeight: 12 }]);
  });

  it("leaves the replay marker untouched when sync is further ahead than the bound", async () => {
    const { committer, db } = await setup({ syncCheckpoint: 20, replayMarker: 10 });

    const result = await committer.commitHandoffTail({
      stream: "replay:gov",
      modules: new Set(["gov"]),
      nextHeight: 11,
      maxBlocks: 5,
      loadBlocks: async () => []
    });

    expect(result).toEqual({ completed: false, lastReplayedHeight: 10 });
    expect(await checkpoints(db)).toEqual([
      { stream: "replay:gov", lastHeight: 10 },
      { stream: "sync", lastHeight: 20 }
    ]);
  });

  async function isHandoffLockFree(db: ChainDatabase) {
    return await db.transaction(async tx => {
      const [row] = await tx.execute<{ free: boolean }>(sql.raw(`SELECT pg_try_advisory_xact_lock(${REPLAY_HANDOFF_LOCK_KEY}) AS free`));
      return row.free;
    });
  }

  async function checkpoints(db: ChainDatabase) {
    return await db.select({ stream: IndexerState.stream, lastHeight: IndexerState.lastHeight }).from(IndexerState).orderBy(IndexerState.stream);
  }

  function emptyBlock(height: number): DecodedBlock {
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

  async function setup(input: { syncCheckpoint: number; replayMarker: number }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(IndexerState);
    await db.insert(IndexerState).values([
      { stream: "sync", lastHeight: input.syncCheckpoint, updatedAt: new Date() },
      { stream: "replay:gov", lastHeight: input.replayMarker, updatedAt: new Date() }
    ]);

    return { committer: container.resolve(BlockCommitterService), db };
  }
});
