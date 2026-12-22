import { sql } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { BlockArchiveService } from "@src/archive/block-archive.service";
import { envSchema } from "@src/config/env.config";
import { Accounts, IndexerState, Providers } from "@src/db/schema";
import type { GenesisImportService } from "@src/genesis/genesis-import.service";
import { BlockCommitterService } from "@src/pipeline/block-committer.service";
import type { BlockDecoderService } from "@src/pipeline/block-decoder.service";
import type { DecodedBlock } from "@src/pipeline/decoded-block";
import { ModuleReplayRunnerService } from "@src/pipeline/module-replay/module-replay-runner.service";
import { ModuleResetService } from "@src/pipeline/module-replay/module-reset.service";
import type { ReplayableModule } from "@src/pipeline/modules";
import { REPLAY_HANDOFF_LOCK_KEY } from "@src/pipeline/modules";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";

describe(ModuleReplayRunnerService.name, () => {
  it("refuses a replay starting past the block after the sync checkpoint and leaves the module and checkpoints untouched", async () => {
    const { runner, db, logger } = await setup({ module: "provider", fromHeight: 102, reset: true, syncCheckpoint: 100 });

    await expect(runner.start()).rejects.toThrow("BACKFILL_FROM_HEIGHT 102 is above the block after the sync checkpoint 100");

    expect(await checkpoints(db)).toEqual([{ stream: "sync", lastHeight: 100 }]);
    expect(await db.select().from(Providers)).toHaveLength(1);
    expect(await isHandoffLockFree(db)).toBe(true);
    expect(logger.error).toHaveBeenCalledWith({ event: "REPLAY_START_ABOVE_SYNC", module: "provider", fromHeight: 102, syncCheckpoint: 100 });
  });

  it("resets and hands off a replay starting at the block right after the sync checkpoint", async () => {
    const { runner, db, logger } = await setup({ module: "provider", fromHeight: 101, reset: true, syncCheckpoint: 100 });

    await runner.start();

    expect(await checkpoints(db)).toEqual([{ stream: "sync", lastHeight: 100 }]);
    expect(await db.select().from(Providers)).toEqual([]);
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "REPLAY_COMPLETED", module: "provider", handoffHeight: 100 }));
  });

  it("starts a replay at any height while no sync checkpoint exists", async () => {
    const { runner, db, logger, decoder } = await setup({ module: "gov", fromHeight: 5_000, toHeight: 5_000 });
    decoder.decode.mockReturnValue(emptyBlock(5_000));

    await runner.start();

    expect(await checkpoints(db)).toEqual([]);
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "REPLAY_STARTED", module: "gov", fromHeight: 5_000 }));
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "REPLAY_COMPLETED", module: "gov", handoffHeight: 5_000 }));
    expect(logger.error).not.toHaveBeenCalled();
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

  async function setup(input: { module: ReplayableModule; fromHeight: number; toHeight?: number; reset?: boolean; syncCheckpoint?: number }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.execute(sql`TRUNCATE cosmos.accounts CASCADE`);
    await db.delete(IndexerState);
    if (input.syncCheckpoint !== undefined) {
      await db.insert(IndexerState).values({ stream: "sync", lastHeight: input.syncCheckpoint, updatedAt: new Date() });
    }
    const [account] = await db
      .insert(Accounts)
      .values({ address: `akash1replay${Date.now()}` })
      .returning();
    await db.insert(Providers).values({ ownerAccountId: account.id, hostUri: "https://p.example", attributes: [], lastProcessedHeight: 1, createdHeight: 1 });

    const config = envSchema.parse({
      POSTGRES_DB_URI: "postgres://integration:integration@localhost:5432/integration",
      INDEXER_ROLE: "backfill",
      BACKFILL_MODULE: input.module,
      BACKFILL_FROM_HEIGHT: String(input.fromHeight),
      BACKFILL_TO_HEIGHT: input.toHeight === undefined ? "" : String(input.toHeight),
      BACKFILL_RESET_MODULE: input.reset ? "true" : "false",
      GENESIS_IMPORT: "false"
    });
    const logger = mock<LoggerService>();
    const decoder = mock<BlockDecoderService>();
    const runner = new ModuleReplayRunnerService(
      db,
      mock<RpcClientPool>(),
      decoder,
      container.resolve(BlockCommitterService),
      mock<BlockArchiveService>(),
      mock<GenesisImportService>(),
      container.resolve(ModuleResetService),
      config,
      logger
    );

    return { runner, db, logger, decoder };
  }
});
