import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Blocks, Validators } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { ValidatorBlocksService } from "@src/services/validator-blocks/validator-blocks.service";

const DATETIME = "2026-12-01T00:00:00.000Z";

describe(ValidatorBlocksService.name, () => {
  it("pages through the blocks a validator proposed, newest first", async () => {
    const { service } = await setup();

    const first = await service.list("akashvaloper1alpha", { limit: 2 });
    const second = await service.list("akashvaloper1alpha", { limit: 2, before: first?.nextCursor as number });

    expect(first).toEqual({
      blocks: [
        { height: 7, datetime: DATETIME, hash: "AB07", transactionCount: 7 },
        { height: 5, datetime: DATETIME, hash: "AB05", transactionCount: 5 }
      ],
      nextCursor: 5
    });
    expect(second).toEqual({ blocks: [{ height: 1, datetime: DATETIME, hash: "AB01", transactionCount: 1 }], nextCursor: null });
  });

  it("has no next page when the last block fills the page", async () => {
    const { service } = await setup();

    expect((await service.list("akashvaloper1alpha", { limit: 3 }))?.nextCursor).toBeNull();
  });

  it("lists nothing for a validator without a consensus address and knows no unindexed one", async () => {
    const { service } = await setup();

    expect(await service.list("akashvaloper1gamma", { limit: 2 })).toEqual({ blocks: [], nextCursor: null });
    expect(await service.list("akashvaloper1unknown", { limit: 2 })).toBeNull();
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(Validators);
    await db.delete(Blocks);
    await db
      .insert(Validators)
      .values([
        { operatorAddress: "akashvaloper1alpha", hexAddress: "AA" },
        { operatorAddress: "akashvaloper1beta", hexAddress: "BB" },
        { operatorAddress: "akashvaloper1gamma" }
      ]);
    await db.insert(Blocks).values(
      [
        [1, "AA"],
        [4, "BB"],
        [5, "AA"],
        [7, "AA"]
      ].map(([height, proposerAddress]) => buildBlock(Number(height), String(proposerAddress)))
    );

    return { service: new ValidatorBlocksService(db) };
  }

  function buildBlock(height: number, proposerAddress: string) {
    return { height, datetime: new Date(DATETIME), hash: Buffer.from(`ab0${height}`, "hex"), proposerAddress, txCount: height };
  }
});
