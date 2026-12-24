import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import type { BlockSignatureList, ListedBlock } from "@src/http-schemas/blocks.schema";
import { BlockQueryService } from "@src/services/block-query/block-query.service";
import { BlockSignaturesService } from "@src/services/block-signatures/block-signatures.service";
import { BlockStatsService } from "@src/services/block-stats/block-stats.service";

describe("blocksRouter", () => {
  it("lists the latest blocks with the requested limit", async () => {
    const { app, blockQuery } = setup();
    const block = buildSummary(42);
    blockQuery.list.mockResolvedValue([block]);

    const response = await app.request("/v1/blocks?limit=5");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [block] });
    expect(blockQuery.list).toHaveBeenCalledWith({ limit: 5, before: undefined });
  });

  it("defaults the limit to 20 and rejects one above 100", async () => {
    const { app, blockQuery } = setup();
    blockQuery.list.mockResolvedValue([]);

    await app.request("/v1/blocks");
    const rejected = await app.request("/v1/blocks?limit=101");

    expect(blockQuery.list).toHaveBeenCalledWith({ limit: 20, before: undefined });
    expect(rejected.status).toBe(400);
  });

  it("lists the blocks below a height and rejects a height that cannot exist", async () => {
    const { app, blockQuery } = setup();
    blockQuery.list.mockResolvedValue([]);

    await app.request("/v1/blocks?before=42");

    expect(blockQuery.list).toHaveBeenCalledWith({ limit: 20, before: 42 });
    expect((await app.request("/v1/blocks?before=0")).status).toBe(400);
  });

  it("returns who signed a block and 404 for a height that is not indexed", async () => {
    const { app, blockSignatures } = setup();
    const signatures: BlockSignatureList = {
      status: "recorded",
      signed: [{ hexAddress: "AA", operatorAddress: "akashvaloper1a", moniker: "Alice", avatarUrl: null }],
      votedNil: [],
      missed: [],
      unidentifiedMissedCount: 1
    };
    blockSignatures.getByHeight.mockImplementation(async height => (height === 42 ? signatures : null));

    const found = await app.request("/v1/blocks/42/signatures");
    const missing = await app.request("/v1/blocks/43/signatures");

    expect(await found.json()).toEqual({ data: signatures });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual(expect.objectContaining({ message: "Block not found" }));
  });

  it("returns the counts of the latest 24 hours", async () => {
    const { app, blockStats } = setup();
    const stats = { latestHeight: 42, latestDatetime: "2026-08-11T00:00:00.000Z", blockCount: 10, transactionCount: 3, averageBlockSeconds: 6.1 };
    blockStats.get.mockResolvedValue(stats);

    const response = await app.request("/v1/block-stats");

    expect(await response.json()).toEqual({ data: stats });
  });

  it("returns a block by height and 404 for a height that is not indexed", async () => {
    const { app, blockQuery } = setup();
    const block = { ...buildSummary(42), parentHash: null, transactions: [] };
    blockQuery.getByHeight.mockImplementation(async height => (height === 42 ? block : null));

    const found = await app.request("/v1/blocks/42");
    const missing = await app.request("/v1/blocks/43");

    expect(await found.json()).toEqual({ data: block });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual(expect.objectContaining({ code: "not_found" }));
  });

  it("rejects a non-numeric height", async () => {
    const { app } = setup();

    expect((await app.request("/v1/blocks/latest")).status).toBe(400);
    expect((await app.request("/v1/blocks/9223372036854775808")).status).toBe(400);
  });

  function setup() {
    const blockQuery = mock<BlockQueryService>();
    container.registerInstance(BlockQueryService, blockQuery);
    const blockSignatures = mock<BlockSignaturesService>();
    container.registerInstance(BlockSignaturesService, blockSignatures);
    const blockStats = mock<BlockStatsService>();
    container.registerInstance(BlockStatsService, blockStats);
    return { app: createApp("api"), blockQuery, blockSignatures, blockStats };
  }

  function buildSummary(height: number): ListedBlock {
    return {
      height,
      datetime: "2026-08-11T00:00:00.000Z",
      hash: "AA",
      proposer: { address: "PROP", operatorAddress: null, accountAddress: null, moniker: null, avatarUrl: null },
      transactionCount: 0,
      totalTransactionCount: 7
    };
  }
});
