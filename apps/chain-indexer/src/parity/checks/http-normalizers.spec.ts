import { describe, expect, it } from "vitest";

import {
  normalizeLegacyAddressTransactions,
  normalizeLegacyBlock,
  normalizeLegacyBlockSummaries,
  normalizeLegacyGraph,
  normalizeV2AddressTransactions,
  normalizeV2Block,
  normalizeV2BlockSummaries,
  normalizeV2NetworkDays
} from "@src/parity/checks/http-normalizers";

const V2_PROPOSER = { address: "P", operatorAddress: null, accountAddress: null, moniker: null, avatarUrl: null };

describe("http normalizers", () => {
  it("reduces both block detail shapes to the same fields", () => {
    const legacy = normalizeLegacyBlock({
      height: 10,
      datetime: "2026-09-25T21:44:19.314Z",
      hash: "AB",
      gasUsed: 5,
      gasWanted: 7,
      proposer: { address: "P" },
      transactions: [{ hash: "T1", isSuccess: false, error: "failed", fee: 3, messages: [{ type: "/b.Msg" }, { type: "/a.Msg", amount: 1 }] }]
    });
    const v2 = normalizeV2Block({
      height: 10,
      datetime: "2026-09-25T21:44:19.314Z",
      hash: "AB",
      parentHash: null,
      proposer: V2_PROPOSER,
      transactionCount: 1,
      transactions: [
        {
          index: 0,
          hash: "T1",
          code: 11,
          gasUsed: 5,
          error: "failed",
          gasWanted: 7,
          fee: [],
          memo: null,
          messages: [
            { index: 0, type: "/a.Msg", amount: null },
            { index: 1, type: "/b.Msg", amount: null }
          ]
        }
      ]
    });

    expect(legacy).toEqual(v2);
    expect(v2).toEqual({
      height: 10,
      datetime: "2026-09-25T21:44:19.314Z",
      hash: "AB",
      gasUsed: 5,
      gasWanted: 7,
      transactions: [{ hash: "T1", isSuccess: false, error: "failed", messageTypes: ["/a.Msg", "/b.Msg"] }]
    });
  });

  it("reads a legacy transaction without an error as having none", () => {
    const legacy = normalizeLegacyBlock({
      height: 10,
      datetime: "d",
      hash: "AB",
      gasUsed: 5,
      gasWanted: 7,
      transactions: [{ hash: "T1", isSuccess: true, messages: [] }]
    });

    expect(legacy.transactions).toEqual([{ hash: "T1", isSuccess: true, error: null, messageTypes: [] }]);
  });

  it("sums a block's gas from its transactions on the v2 side", () => {
    const v2 = normalizeV2Block({
      height: 1,
      datetime: "d",
      hash: "H",
      parentHash: null,
      proposer: V2_PROPOSER,
      transactionCount: 2,
      transactions: [
        { index: 0, hash: "A", code: 0, gasUsed: 1, error: null, gasWanted: 2, fee: [], memo: null, messages: [] },
        { index: 1, hash: "B", code: 0, gasUsed: 10, error: null, gasWanted: 20, fee: [], memo: null, messages: [] }
      ]
    });

    expect(v2).toMatchObject({ gasUsed: 11, gasWanted: 22 });
  });

  it("keys block summaries by height with their datetime and transaction counts", () => {
    expect(normalizeLegacyBlockSummaries([{ height: 3, datetime: "d3", transactionCount: 2, totalTransactionCount: 9 }])).toEqual(
      new Map([[3, { height: 3, datetime: "d3", transactionCount: 2, totalTransactionCount: 9 }]])
    );
    expect(normalizeV2BlockSummaries([{ height: 3, datetime: "d3", hash: "H", proposer: V2_PROPOSER, transactionCount: 2, totalTransactionCount: 9 }])).toEqual(
      new Map([[3, { height: 3, datetime: "d3", transactionCount: 2, totalTransactionCount: 9 }]])
    );
  });

  it("reduces both address history shapes to the same fields", () => {
    const legacy = normalizeLegacyAddressTransactions({ results: [{ height: 9, hash: "T", isSuccess: true, messages: [{ type: "/x" }] }], hasMore: false });
    const v2 = normalizeV2AddressTransactions({
      hasMore: true,
      nextCursor: "1-0",
      transactions: [
        {
          height: 9,
          datetime: "d",
          hash: "T",
          code: 0,
          gasUsed: 1,
          error: null,
          gasWanted: 1,
          fee: [],
          memo: null,
          roles: ["signer"],
          messages: [{ index: 0, type: "/x", amount: null }]
        }
      ]
    });

    expect(v2.transactions).toEqual(legacy.transactions);
    expect(v2).toEqual({ transactions: [{ height: 9, hash: "T", isSuccess: true, messageTypes: ["/x"] }], hashesTheAddressDidNotSign: new Set() });
  });

  it("compares an address history transaction's message types regardless of the order the legacy side lists them in", () => {
    const legacy = normalizeLegacyAddressTransactions({
      results: [{ height: 9, hash: "T", isSuccess: true, messages: [{ type: "/b.MsgRevoke" }, { type: "/a.MsgRevokeAllowance" }] }],
      hasMore: false
    });
    const v2 = normalizeV2AddressTransactions({
      total: 1,
      hasMore: false,
      nextCursor: null,
      transactions: [
        {
          height: 9,
          datetime: "d",
          hash: "T",
          code: 0,
          error: null,
          gasUsed: 1,
          gasWanted: 1,
          fee: [],
          memo: null,
          roles: ["signer"],
          messages: [
            { index: 0, type: "/a.MsgRevokeAllowance", amount: null },
            { index: 1, type: "/b.MsgRevoke", amount: null }
          ]
        }
      ]
    });

    expect(v2.transactions).toEqual(legacy.transactions);
  });

  it("lists the transactions the address did not sign", () => {
    const tx = { datetime: "d", code: 0, gasUsed: 1, error: null, gasWanted: 1, fee: [], memo: null, messages: [] };

    const v2 = normalizeV2AddressTransactions({
      hasMore: false,
      nextCursor: null,
      transactions: [
        { ...tx, height: 9, hash: "SIGNED", roles: ["signer", "sender"] },
        { ...tx, height: 8, hash: "RECEIVED", roles: ["receiver"] },
        { ...tx, height: 7, hash: "PAID_FEE", roles: ["sender"] }
      ]
    });

    expect(v2.hashesTheAddressDidNotSign).toEqual(new Set(["RECEIVED", "PAID_FEE"]));
  });

  it("keeps a legacy graph's closed days by date and drops the open day stamped with its newest block's time", () => {
    const days = normalizeLegacyGraph({
      currentValue: 9,
      compareValue: 8,
      snapshots: [
        { date: "2026-01-01T00:00:00.000Z", value: 5 },
        { date: "2026-01-02T00:00:00.000Z", value: 6.5 },
        { date: "2026-01-03T04:07:17.713Z", value: 9 }
      ]
    });

    expect(days).toEqual(
      new Map([
        ["2026-01-01", 5],
        ["2026-01-02", 6.5]
      ])
    );
  });

  it("reduces a closed day to the legacy graph values, with USDC and ACT as one stablecoin figure and USD in micro units", () => {
    const days = normalizeV2NetworkDays({
      height: 50,
      datetime: "d",
      activeLeaseCount: 0,
      totalLeaseCount: 0,
      transactionCount: 0,
      activeProviderCount: 0,
      active: { cpuUnits: 0, gpuUnits: 0, memoryBytes: 0, ephemeralStorageBytes: 0, persistentStorageBytes: 0 },
      totalSpent: { uakt: "0", uusdc: "0", uact: "0" },
      totalUsdSpent: "0",
      daily: [
        {
          date: "2026-01-01",
          closeHeight: 40,
          activeLeaseCount: 2,
          totalLeaseCount: 9,
          totalTransactionCount: 77,
          dailyLeaseCount: 3,
          activeProviderCount: 4,
          active: { cpuUnits: 1000, gpuUnits: 1, memoryBytes: 2048, ephemeralStorageBytes: 4000, persistentStorageBytes: 96 },
          totalSpent: { uakt: "0", uusdc: "0", uact: "0" },
          dailySpent: { uakt: "123.400000000000000000", uusdc: "10.5", uact: "20.25" },
          dailyUsdSpent: "1.234567800000000000",
          totalUsdSpent: "0"
        },
        {
          date: "2026-01-02",
          closeHeight: 45,
          activeLeaseCount: 2,
          totalLeaseCount: 9,
          totalTransactionCount: 77,
          dailyLeaseCount: 0,
          activeProviderCount: 4,
          active: { cpuUnits: 1000, gpuUnits: 1, memoryBytes: 2048, ephemeralStorageBytes: 4000, persistentStorageBytes: 96 },
          totalSpent: { uakt: "0", uusdc: "0", uact: "0" },
          dailySpent: { uakt: "5", uusdc: "10.5", uact: "20.25" },
          dailyUsdSpent: null,
          totalUsdSpent: "0"
        }
      ]
    });

    const closing = { activeLeaseCount: 2, totalLeaseCount: 9, activeCPU: 1000, activeGPU: 1, activeMemory: 2048, activeStorage: 4096 };
    expect(days).toEqual(
      new Map([
        ["2026-01-01", { ...closing, dailyLeaseCount: 3, dailyUAktSpent: 123.4, dailyUUsdcSpent: 30.75, dailyUUsdSpent: 1_234_567.8 }],
        ["2026-01-02", { ...closing, dailyLeaseCount: 0, dailyUAktSpent: 5, dailyUUsdcSpent: 30.75, dailyUUsdSpent: 30.75 }]
      ])
    );
  });
});
