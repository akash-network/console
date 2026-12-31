import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Blocks } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { BlockStatsService } from "@src/services/block-stats/block-stats.service";

describe(BlockStatsService.name, () => {
  it("counts the 24 hours up to the newest block and leaves out what came before", async () => {
    const { service } = await setup([
      { height: 1, datetime: "2026-08-10T11:59:59Z", txCount: 100 },
      { height: 2, datetime: "2026-08-10T12:00:00Z", txCount: 1 },
      { height: 3, datetime: "2026-08-11T00:00:00Z", txCount: 0 },
      { height: 4, datetime: "2026-08-11T12:00:00Z", txCount: 5 }
    ]);

    expect(await service.get()).toEqual({
      latestHeight: 4,
      latestDatetime: "2026-08-11T12:00:00.000Z",
      blockCount: 3,
      transactionCount: 6,
      averageBlockSeconds: 43_200
    });
  });

  it("has no average block time while there is a single block", async () => {
    const { service } = await setup([{ height: 1, datetime: "2026-08-11T12:00:00Z", txCount: 2 }]);

    expect(await service.get()).toMatchObject({ blockCount: 1, transactionCount: 2, averageBlockSeconds: null });
  });

  it("returns nothing before any block is indexed", async () => {
    const { service } = await setup([]);

    expect(await service.get()).toBeNull();
  });

  async function setup(blocks: { height: number; datetime: string; txCount: number }[]) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(Blocks);
    if (blocks.length > 0) {
      await db.insert(Blocks).values(
        blocks.map(({ height, datetime, txCount }) => ({
          height,
          datetime: new Date(datetime),
          hash: Buffer.from([height]),
          parentHash: null,
          proposerAddress: "PROPOSER",
          txCount
        }))
      );
    }

    return { service: container.resolve(BlockStatsService) };
  }
});
