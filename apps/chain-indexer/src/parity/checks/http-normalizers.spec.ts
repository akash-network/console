import { describe, expect, it } from "vitest";

import {
  normalizeLegacyAddressTransactions,
  normalizeLegacyBlock,
  normalizeLegacyBlockSummaries,
  normalizeLegacyNetworkStats,
  normalizeV2AddressTransactions,
  normalizeV2Block,
  normalizeV2BlockSummaries,
  normalizeV2NetworkStats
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

    expect(legacy).toEqual(v2);
    expect(v2).toEqual({ transactions: [{ height: 9, hash: "T", isSuccess: true, messageTypes: ["/x"] }] });
  });

  it("compares an address history transaction's message types regardless of the order the legacy side lists them in", () => {
    const legacy = normalizeLegacyAddressTransactions({
      results: [{ height: 9, hash: "T", isSuccess: true, messages: [{ type: "/b.MsgRevoke" }, { type: "/a.MsgRevokeAllowance" }] }],
      hasMore: false
    });
    const v2 = normalizeV2AddressTransactions({
      total: 1,
      hasMore: false,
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

    expect(legacy).toEqual(v2);
  });

  it("reduces both network stat shapes to whole u-denom and micro-USD spend and active resources", () => {
    const legacy = normalizeLegacyNetworkStats({
      height: 50,
      activeLeaseCount: 2,
      totalLeaseCount: 9,
      activeCPU: 1000,
      activeGPU: 1,
      activeMemory: 2048,
      activeStorage: 4096,
      totalUAktSpent: 123.4,
      totalUUsdcSpent: 10,
      totalUActSpent: 0,
      totalUUsdSpent: 1_234_567.8
    });
    const v2 = normalizeV2NetworkStats({
      height: 50,
      datetime: "d",
      activeLeaseCount: 2,
      totalLeaseCount: 9,
      transactionCount: 77,
      activeProviderCount: 3,
      active: { cpuUnits: 1000, gpuUnits: 1, memoryBytes: 2048, ephemeralStorageBytes: 4000, persistentStorageBytes: 96 },
      totalSpent: { uakt: "123.400000000000000000", uusdc: "10", uact: "0" },
      totalUsdSpent: "1.234567800000000000",
      daily: []
    });

    expect(legacy).toEqual(v2);
    expect(v2).toEqual({
      height: 50,
      activeLeaseCount: 2,
      totalLeaseCount: 9,
      activeCpu: 1000,
      activeGpu: 1,
      activeMemory: 2048,
      activeStorage: 4096,
      totalUaktSpent: 123,
      totalUusdcSpent: 10,
      totalUactSpent: 0,
      totalUusdSpent: 1_234_567
    });
  });
});
