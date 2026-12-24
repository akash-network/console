import { describe, expect, it } from "vitest";

import { HttpCheck } from "@src/parity/checks/http.check";
import type { Fetch } from "@src/providers/fetch.provider";

const LEGACY = "https://legacy.test";
const V2 = "https://v2.test";

const DAY_1 = "2026-01-01";
const DAY_2 = "2026-01-02";
const OPEN_DAY = "2026-01-03";

const LEGACY_CLOSING_VALUES = {
  activeLeaseCount: 1,
  totalLeaseCount: 2,
  dailyLeaseCount: 1,
  activeCPU: 3,
  activeGPU: 0,
  activeMemory: 4,
  activeStorage: 6,
  dailyUAktSpent: 1_000_000.5,
  dailyUUsdcSpent: 2_000_000,
  dailyUUsdSpent: 2_500_000
};

const V2_PROPOSER = { address: "P", operatorAddress: null, accountAddress: null, moniker: null, avatarUrl: null };

describe(HttpCheck.name, () => {
  it("passes when block detail, the block list, address history and the closed days all agree", async () => {
    const { check } = setup({ heights: [10], addresses: ["akash1a"] });

    const result = await check.run();

    expect(result).toEqual({
      name: "http",
      status: "pass",
      summary: "block-detail: 1 height agrees; blocks-list: 2 shared heights agree; address-transactions: 1 address agrees; network-days: 2 closed days agree",
      mismatches: []
    });
  });

  it("fails with the path of each field that differs", async () => {
    const { check } = setup({
      heights: [10],
      v2Overrides: {
        [`${V2}/v1/blocks/10`]: {
          data: v2Block(10, ["T1", "T2"], {
            transactions: [
              { hash: "T1", code: 0 },
              { hash: "ZZ", code: 5 }
            ]
          })
        }
      }
    });

    const result = await check.run();

    expect(result.status).toBe("fail");
    expect(result.mismatches).toEqual([
      { subject: "block 10.transactions[1].hash", expected: "T2", actual: "ZZ" },
      { subject: "block 10.transactions[1].isSuccess", expected: true, actual: false }
    ]);
  });

  it("reports a block one side does not serve", async () => {
    const { check } = setup({ heights: [10], v2Overrides: { [`${V2}/v1/blocks/10`]: { status: 404, body: { error: "not found" } } } });

    const result = await check.run();

    expect(result.mismatches).toEqual([{ subject: "block 10", expected: { status: 200 }, actual: { status: 404 } }]);
  });

  it("counts a height neither side has reached as not comparable instead of agreeing", async () => {
    const { check } = setup({
      heights: [10, 99],
      legacyOverrides: { [`${LEGACY}/v1/blocks/99`]: { status: 404, body: {} } },
      v2Overrides: { [`${V2}/v1/blocks/99`]: { status: 404, body: {} } }
    });

    const result = await check.run();

    expect(result.status).toBe("pass");
    expect(result.summary).toContain("block-detail: 1 height agrees, 1 not reached on both sides");
  });

  it("skips block detail when no configured height is reached on both sides", async () => {
    const { check } = setup({
      heights: [99],
      legacyOverrides: { [`${LEGACY}/v1/blocks/99`]: { status: 404, body: {} } },
      v2Overrides: { [`${V2}/v1/blocks/99`]: { status: 404, body: {} } }
    });

    const result = await check.run();

    expect(result.summary).toContain("block-detail: skipped (no configured height reached on both sides)");
  });

  it("keeps the other parts' results when one part's endpoint fails", async () => {
    const { check } = setup({ heights: [10], legacyOverrides: { [`${LEGACY}/v1/blocks?limit=2`]: { status: 500, body: {} } } });

    const result = await check.run();

    expect(result.status).toBe("fail");
    expect(result.summary).toContain("block-detail: 1 height agrees");
    expect(result.summary).toContain("blocks-list: threw:");
    expect(result.mismatches).toEqual([
      { subject: "blocks-list", expected: "HTTP 200 from both sides", actual: `${LEGACY}/v1/blocks?limit=2 returned HTTP 500` }
    ]);
  });

  it("compares the block list only over the heights both sides return", async () => {
    const { check } = setup({ legacyOverrides: { [`${LEGACY}/v1/blocks?limit=2`]: [legacySummary(13, 4), legacySummary(12, 1)] } });

    const result = await check.run();

    expect(result.status).toBe("pass");
    expect(result.summary).toContain("blocks-list: 1 shared height agrees");
  });

  it("aligns address history on the newest shared height before comparing entries", async () => {
    const { check } = setup({
      addresses: ["akash1a"],
      v2Overrides: {
        [`${V2}/v1/addresses/akash1a/transactions?skip=0&limit=2`]: {
          data: { hasMore: true, nextCursor: "11-0", transactions: [v2Tx(13, "N1"), v2Tx(12, "T9")] }
        }
      }
    });

    const result = await check.run();

    expect(result.status).toBe("pass");
    expect(result.summary).toContain("address-transactions: 1 address agrees");
  });

  it("reports an extra transaction on one side once instead of shifting every entry after it", async () => {
    const { check } = setup({
      addresses: ["akash1a"],
      v2Overrides: {
        [`${V2}/v1/addresses/akash1a/transactions?skip=0&limit=2`]: {
          data: { hasMore: true, nextCursor: "11-0", transactions: [v2Tx(12, "T9"), v2Tx(11, "X1"), v2Tx(11, "T8")] }
        }
      }
    });

    const result = await check.run();

    expect(result.mismatches).toEqual([{ subject: "address akash1a.transactions[X1]", expected: "missing", actual: "present at height 11" }]);
  });

  it("reports one address the api role does not serve without losing the other addresses' results", async () => {
    const { check } = setup({
      addresses: ["akash1a", "akash1b"],
      legacyOverrides: { [`${LEGACY}/v1/addresses/akash1b/transactions/0/2`]: { results: [], hasMore: false } },
      v2Overrides: { [`${V2}/v1/addresses/akash1b/transactions?skip=0&limit=2`]: { status: 400, body: { error: "invalid address" } } }
    });

    const result = await check.run();

    expect(result.status).toBe("fail");
    expect(result.summary).toContain("address-transactions: 2 addresses compared, 1 difference");
    expect(result.mismatches).toEqual([{ subject: "address akash1b", expected: { status: 200 }, actual: { status: 400 } }]);
  });

  it("counts an address neither side serves as not comparable", async () => {
    const { check } = setup({
      addresses: ["akash1a", "akash1b"],
      legacyOverrides: { [`${LEGACY}/v1/addresses/akash1b/transactions/0/2`]: { status: 404, body: {} } },
      v2Overrides: { [`${V2}/v1/addresses/akash1b/transactions?skip=0&limit=2`]: { status: 404, body: {} } }
    });

    const result = await check.run();

    expect(result.status).toBe("pass");
    expect(result.summary).toContain("address-transactions: 1 address agrees, 1 not comparable");
  });

  it("accepts a transaction only the api role lists when the address did not sign it", async () => {
    const { check } = setup({
      addresses: ["akash1a"],
      v2Overrides: {
        [`${V2}/v1/addresses/akash1a/transactions?skip=0&limit=2`]: {
          data: { hasMore: true, nextCursor: "11-0", transactions: [v2Tx(12, "T9"), { ...v2Tx(11, "X1"), roles: ["receiver"] }, v2Tx(11, "T8")] }
        }
      }
    });

    const result = await check.run();

    expect(result.status).toBe("pass");
    expect(result.summary).toContain("address-transactions: 1 address agrees");
  });

  it("fails with the day and graph of a closing count that differs", async () => {
    const { check } = setup({ legacyOverrides: { [`${LEGACY}/v1/graph-data/activeLeaseCount`]: legacyGraph({ [DAY_1]: 1, [DAY_2]: 4 }) } });

    const result = await check.run();

    expect(result.status).toBe("fail");
    expect(result.summary).toContain("network-days: 2 closed days compared, 1 difference");
    expect(result.mismatches).toEqual([{ subject: `${DAY_2}.activeLeaseCount`, expected: 4, actual: 1 }]);
  });

  it("fails when a closing count differs by less than the tolerance a day's spend is given", async () => {
    const { check } = setup({
      v2Overrides: {
        [`${V2}/v1/network-stats?days=2`]: {
          data: v2Stats([v2Day(DAY_1), { ...v2Day(DAY_2), active: { ...v2Day(DAY_2).active, memoryBytes: 64_000_000_000 } }])
        }
      },
      legacyOverrides: { [`${LEGACY}/v1/graph-data/activeMemory`]: legacyGraph({ [DAY_1]: 4, [DAY_2]: 64_000_000_004 }) }
    });

    const result = await check.run();

    expect(result.mismatches).toEqual([{ subject: `${DAY_2}.activeMemory`, expected: 64_000_000_004, actual: 64_000_000_000 }]);
  });

  it("accepts a day on which neither side records stablecoin spend", async () => {
    const { check } = setup({
      v2Overrides: {
        [`${V2}/v1/network-stats?days=2`]: {
          data: v2Stats([v2Day(DAY_1), { ...v2Day(DAY_2), dailySpent: { ...v2Day(DAY_2).dailySpent, uusdc: "0", uact: "0" }, dailyUsdSpent: "0.5" }])
        }
      },
      legacyOverrides: {
        [`${LEGACY}/v1/graph-data/dailyUUsdcSpent`]: legacyGraph({ [DAY_1]: 2_000_000, [DAY_2]: 0 }),
        [`${LEGACY}/v1/graph-data/dailyUUsdSpent`]: legacyGraph({ [DAY_1]: 2_500_000, [DAY_2]: 500_000 })
      }
    });

    const result = await check.run();

    expect(result.status).toBe("pass");
    expect(result.summary).toContain("network-days: 2 closed days agree");
  });

  it("accepts a day's spend that differs by less than one part in 100,000", async () => {
    const { check } = setup({ legacyOverrides: { [`${LEGACY}/v1/graph-data/dailyUUsdcSpent`]: legacyGraph({ [DAY_1]: 2_000_019, [DAY_2]: 1_999_981 }) } });

    const result = await check.run();

    expect(result.status).toBe("pass");
  });

  it("fails when a day's spend differs by more than one part in 100,000", async () => {
    const { check } = setup({
      legacyOverrides: {
        [`${LEGACY}/v1/graph-data/dailyUUsdcSpent`]: legacyGraph({ [DAY_1]: 2_000_021, [DAY_2]: 1_999_979 }),
        [`${LEGACY}/v1/graph-data/dailyUUsdSpent`]: legacyGraph({ [DAY_1]: 2_500_026, [DAY_2]: 2_500_000 })
      }
    });

    const result = await check.run();

    expect(result.mismatches).toEqual([
      { subject: `${DAY_1}.dailyUUsdcSpent`, expected: 2_000_021, actual: 2_000_000 },
      { subject: `${DAY_2}.dailyUUsdcSpent`, expected: 1_999_979, actual: 2_000_000 },
      { subject: `${DAY_1}.dailyUUsdSpent`, expected: 2_500_026, actual: 2_500_000 }
    ]);
  });

  it("counts a day without an AKT price by its stablecoin spend", async () => {
    const { check } = setup({
      v2Overrides: { [`${V2}/v1/network-stats?days=2`]: { data: v2Stats([v2Day(DAY_1), { ...v2Day(DAY_2), dailyUsdSpent: null }]) } },
      legacyOverrides: { [`${LEGACY}/v1/graph-data/dailyUUsdSpent`]: legacyGraph({ [DAY_1]: 2_500_000, [DAY_2]: 2_000_000 }) }
    });

    const result = await check.run();

    expect(result.status).toBe("pass");
  });

  it("leaves out the legacy open day and a day only one side serves", async () => {
    const { check } = setup({
      v2Overrides: { [`${V2}/v1/network-stats?days=2`]: { data: v2Stats([v2Day(DAY_2), v2Day(OPEN_DAY)]) } }
    });

    const result = await check.run();

    expect(result.status).toBe("pass");
    expect(result.summary).toContain("network-days: 1 closed day agrees");
  });

  it("skips the closed days when both sides serve none in common", async () => {
    const { check } = setup({ v2Overrides: { [`${V2}/v1/network-stats?days=2`]: { data: v2Stats([]) } } });

    const result = await check.run();

    expect(result.status).toBe("pass");
    expect(result.summary).toContain("network-days: skipped (no closed day served by both sides)");
  });

  it("is skipped when nothing could be compared", async () => {
    const { check } = setup({
      legacyOverrides: { [`${LEGACY}/v1/blocks?limit=2`]: [legacySummary(30, 0), legacySummary(29, 0)] },
      v2Overrides: { [`${V2}/v1/network-stats?days=2`]: { data: v2Stats([]) } }
    });

    const result = await check.run();

    expect(result.status).toBe("skipped");
  });

  function legacySummary(height: number, transactionCount: number) {
    return { height, datetime: `d${height}`, transactionCount, totalTransactionCount: 0, proposer: { address: "P" } };
  }

  function v2Summary(height: number, transactionCount: number) {
    return { height, datetime: `d${height}`, hash: `H${height}`, proposer: V2_PROPOSER, transactionCount, totalTransactionCount: 0 };
  }

  function legacyBlock(height: number, txHashes: string[]) {
    return {
      height,
      datetime: `d${height}`,
      hash: `H${height}`,
      gasUsed: 10,
      gasWanted: 20,
      proposer: { address: "P" },
      transactions: txHashes.map(hash => ({ hash, isSuccess: true, fee: 1, messages: [{ type: "/m" }] }))
    };
  }

  function v2Block(height: number, txHashes: string[], overrides: { transactions?: { hash: string; code: number }[] } = {}) {
    const transactions = overrides.transactions ?? txHashes.map(hash => ({ hash, code: 0 }));
    return {
      ...v2Summary(height, transactions.length),
      parentHash: null,
      transactions: transactions.map((tx, index) => ({
        index,
        hash: tx.hash,
        code: tx.code,
        gasUsed: 5,
        gasWanted: 10,
        error: null,
        fee: [],
        memo: null,
        messages: [{ index: 0, type: "/m", amount: null }]
      }))
    };
  }

  function legacyTx(height: number, hash: string) {
    return { height, hash, isSuccess: true, messages: [{ type: "/m" }] };
  }

  function v2Tx(height: number, hash: string) {
    return {
      height,
      datetime: `d${height}`,
      hash,
      code: 0,
      gasUsed: 1,
      error: null,
      gasWanted: 1,
      fee: [],
      memo: null,
      roles: ["signer"],
      messages: [{ index: 0, type: "/m", amount: null }]
    };
  }

  function legacyGraph(closedDays: Record<string, number>) {
    return {
      currentValue: 0,
      compareValue: 0,
      snapshots: [
        ...Object.entries(closedDays).map(([date, value]) => ({ date: `${date}T00:00:00.000Z`, value })),
        { date: `${OPEN_DAY}T10:20:30.000Z`, value: 77 }
      ]
    };
  }

  function v2Day(date: string) {
    return {
      date,
      closeHeight: 10,
      activeLeaseCount: 1,
      totalLeaseCount: 2,
      totalTransactionCount: 0,
      dailyLeaseCount: 1,
      activeProviderCount: 1,
      active: { cpuUnits: 3, gpuUnits: 0, memoryBytes: 4, ephemeralStorageBytes: 5, persistentStorageBytes: 1 },
      totalSpent: { uakt: "0", uusdc: "0", uact: "0" },
      dailySpent: { uakt: "1000000.500000000000000000", uusdc: "500000", uact: "1500000" },
      dailyUsdSpent: "2.5",
      totalUsdSpent: "0"
    };
  }

  function v2Stats(daily: object[]) {
    return {
      height: 12,
      datetime: "d12",
      activeLeaseCount: 1,
      totalLeaseCount: 2,
      transactionCount: 0,
      activeProviderCount: 1,
      active: { cpuUnits: 3, gpuUnits: 0, memoryBytes: 4, ephemeralStorageBytes: 5, persistentStorageBytes: 1 },
      totalSpent: { uakt: "6", uusdc: "7", uact: "8" },
      totalUsdSpent: "9.5",
      daily
    };
  }

  function setup(input: { heights?: number[]; addresses?: string[]; legacyOverrides?: Record<string, unknown>; v2Overrides?: Record<string, unknown> }) {
    const responses: Record<string, unknown> = {
      [`${LEGACY}/v1/blocks?limit=2`]: [legacySummary(12, 1), legacySummary(11, 0)],
      [`${LEGACY}/v1/blocks/10`]: legacyBlock(10, ["T1", "T2"]),
      [`${LEGACY}/v1/addresses/akash1a/transactions/0/2`]: { results: [legacyTx(12, "T9"), legacyTx(11, "T8")], hasMore: true },
      ...Object.fromEntries(
        Object.entries(LEGACY_CLOSING_VALUES).map(([graph, value]) => [`${LEGACY}/v1/graph-data/${graph}`, legacyGraph({ [DAY_1]: value, [DAY_2]: value })])
      ),
      [`${V2}/v1/blocks?limit=2`]: { data: [v2Summary(12, 1), v2Summary(11, 0)] },
      [`${V2}/v1/blocks/10`]: { data: v2Block(10, ["T1", "T2"]) },
      [`${V2}/v1/addresses/akash1a/transactions?skip=0&limit=2`]: {
        data: { hasMore: true, nextCursor: "11-0", transactions: [v2Tx(12, "T9"), v2Tx(11, "T8")] }
      },
      [`${V2}/v1/network-stats?days=2`]: { data: v2Stats([v2Day(DAY_1), v2Day(DAY_2)]) },
      ...input.legacyOverrides,
      ...input.v2Overrides
    };
    const requested: string[] = [];
    const fetch: Fetch = async url => {
      requested.push(String(url));
      const response = responses[String(url)];
      if (response === undefined) return new Response("missing stub", { status: 500 });
      const { status, body } = isStatusStub(response) ? response : { status: 200, body: response };
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    };
    const check = new HttpCheck(fetch, {
      legacyBaseUrl: LEGACY,
      v2BaseUrl: V2,
      heights: input.heights ?? [],
      addresses: input.addresses ?? [],
      sampleLimit: 2,
      days: 2
    });
    return { check, requested };
  }

  function isStatusStub(value: unknown): value is { status: number; body: unknown } {
    return typeof value === "object" && value !== null && "status" in value && "body" in value;
  }
});
