import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import {
  chunkKey,
  chunkRangeFor,
  fetchSourcedRawBlock,
  heightOfStagedBlockKey,
  heightsIn,
  isRangeContained,
  stagedBlockKey,
  stagedBlockPrefix
} from "@src/archive/archive-layout";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";

import { buildRawBlockRecord } from "@test/fakes/build-raw-block-record";

describe(chunkRangeFor.name, () => {
  it("starts the first chunk range at height 1, since no block has height 0", () => {
    expect(chunkRangeFor(1)).toEqual({ start: 1, end: 999 });
    expect(chunkRangeFor(999)).toEqual({ start: 1, end: 999 });
  });

  it("maps height 1000 into the second chunk range", () => {
    expect(chunkRangeFor(1_000)).toEqual({ start: 1_000, end: 1_999 });
  });

  it("maps height 1999 into the second chunk range", () => {
    expect(chunkRangeFor(1_999)).toEqual({ start: 1_000, end: 1_999 });
  });

  it("maps a large height into its aligned chunk range", () => {
    expect(chunkRangeFor(23_456_789)).toEqual({ start: 23_456_000, end: 23_456_999 });
  });
});

describe(isRangeContained.name, () => {
  it("contains a range exactly matching the bounds", () => {
    expect(isRangeContained({ start: 2_000, end: 2_999 }, 2_000, 2_999)).toBe(true);
  });

  it("contains a range strictly inside the bounds", () => {
    expect(isRangeContained({ start: 2_000, end: 2_999 }, 1_500, 3_500)).toBe(true);
  });

  it("does not contain a range whose start is below the lower bound", () => {
    expect(isRangeContained({ start: 2_000, end: 2_999 }, 2_500, 3_500)).toBe(false);
  });

  it("does not contain a range whose end is above the upper bound", () => {
    expect(isRangeContained({ start: 2_000, end: 2_999 }, 1_500, 2_500)).toBe(false);
  });

  it("does not contain the first chunk range when heights start at 1", () => {
    expect(isRangeContained({ start: 0, end: 999 }, 1, 5_000)).toBe(false);
  });
});

describe(chunkKey.name, () => {
  it("builds a zero-padded chunk key under the chain id", () => {
    expect(chunkKey("sandbox-01", { start: 2_000, end: 2_999 })).toBe("sandbox-01/chunks/0000002000-0000002999.ndjson.zst");
  });

  it("keeps keys sortable for heights above ten digits of padding", () => {
    expect(chunkKey("akashnet-2", { start: 23_456_000, end: 23_456_999 })).toBe("akashnet-2/chunks/0023456000-0023456999.ndjson.zst");
  });
});

describe(stagedBlockKey.name, () => {
  it("builds a zero-padded staged block key under the chain id", () => {
    expect(stagedBlockKey("sandbox-01", 1_234)).toBe("sandbox-01/blocks/0000001234.json.zst");
  });
});

describe(stagedBlockPrefix.name, () => {
  it("covers a chain's staged blocks and none of its chunks", () => {
    expect(stagedBlockKey("sandbox-01", 7).startsWith(stagedBlockPrefix("sandbox-01"))).toBe(true);
    expect(chunkKey("sandbox-01", { start: 1, end: 999 }).startsWith(stagedBlockPrefix("sandbox-01"))).toBe(false);
  });
});

describe(heightOfStagedBlockKey.name, () => {
  it("reads the height back out of a staged block key", () => {
    expect(heightOfStagedBlockKey("akashnet-2", stagedBlockKey("akashnet-2", 29_912_000))).toBe(29_912_000);
  });
});

describe(heightsIn.name, () => {
  it("lists every height of a range, both ends included", () => {
    expect(heightsIn({ start: 1, end: 4 })).toEqual([1, 2, 3, 4]);
  });
});

describe(fetchSourcedRawBlock.name, () => {
  it("pairs the block and its results and names the node the block came from", async () => {
    const pool = mock<RpcClientPool>();
    const expected = buildRawBlockRecord(7);
    pool.getSourcedBlock.mockResolvedValue({ result: expected.block, node: "node-b" });
    pool.getBlockResults.mockResolvedValue(expected.block_results);

    const sourced = await fetchSourcedRawBlock(pool, 7, { excludeNode: "node-a" });

    expect(sourced).toEqual({ record: expected, node: "node-b" });
    expect(pool.getSourcedBlock).toHaveBeenCalledWith(7, { excludeNode: "node-a" });
    expect(pool.getBlockResults).toHaveBeenCalledWith(7, { excludeNode: "node-a" });
  });

  it("asks any node when no node is excluded", async () => {
    const pool = mock<RpcClientPool>();
    pool.getSourcedBlock.mockResolvedValue({ result: buildRawBlockRecord(7).block, node: "node-a" });
    pool.getBlockResults.mockResolvedValue(buildRawBlockRecord(7).block_results);

    await fetchSourcedRawBlock(pool, 7);

    expect(pool.getSourcedBlock).toHaveBeenCalledWith(7, {});
  });
});
