import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { EnvConfig } from "@src/config/env.config";
import { BlockSignatures } from "@src/db/schema";
import { PRUNE_MARGIN_BLOCKS, SignaturePruningJob } from "@src/jobs/signature-pruning/signature-pruning.job";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";

const WINDOW_BLOCKS = 10;

describe(SignaturePruningJob.name, () => {
  it("deletes the heights older than the window and its margin, counted back from the newest one", async () => {
    const newestHeight = 5_000;
    const oldestKeptHeight = newestHeight - WINDOW_BLOCKS - PRUNE_MARGIN_BLOCKS + 1;
    const { job, readHeights, logger } = await setup({
      heights: [oldestKeptHeight - 2, oldestKeptHeight - 1, oldestKeptHeight, newestHeight - 1, newestHeight]
    });

    await job.run();

    expect(await readHeights()).toEqual([oldestKeptHeight, newestHeight - 1, newestHeight]);
    expect(logger.info).toHaveBeenCalledWith({ event: "SIGNATURES_PRUNED", deleted: 2, keptFromHeight: oldestKeptHeight, newestHeight });
  });

  it("keeps every height while the table holds less than the window and its margin", async () => {
    const { job, readHeights } = await setup({ heights: [100, 101, 102] });

    await job.run();

    expect(await readHeights()).toEqual([100, 101, 102]);
  });

  it("does nothing before the first commit is stored", async () => {
    const { job, readHeights, logger } = await setup({ heights: [] });

    await job.run();

    expect(await readHeights()).toEqual([]);
    expect(logger.info).toHaveBeenCalledWith({ event: "SIGNATURE_PRUNING_EMPTY" });
  });

  async function setup(input: { heights: number[] }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(BlockSignatures);
    if (input.heights.length > 0) {
      await db
        .insert(BlockSignatures)
        .values(input.heights.map(height => ({ height, signedValidatorIds: [1], nilValidatorIds: [], missedValidatorIds: [], unidentifiedMissedCount: 0 })));
    }
    const logger = mock<LoggerService>();
    const job = new SignaturePruningJob(db, mock<EnvConfig>({ VALIDATOR_SIGNATURE_WINDOW_BLOCKS: WINDOW_BLOCKS }), logger);

    return {
      job,
      logger,
      readHeights: async () =>
        (await db.select({ height: BlockSignatures.height }).from(BlockSignatures).orderBy(BlockSignatures.height)).map(row => row.height)
    };
  }
});
