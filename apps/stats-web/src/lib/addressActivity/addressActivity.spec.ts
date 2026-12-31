import { describe, expect, it, vi } from "vitest";

import { collectActivity, MAX_EXPORTED_CHANGES, toActivityCsv, toActivityQuery } from "./addressActivity";

import { BUILT_IN_UNITS } from "@/lib/coins/coins";
import type { BalanceChange } from "@/services/explorer-api/explorer-api.service";

describe(toActivityQuery.name, () => {
  it("covers the whole of the last day", () => {
    expect(toActivityQuery({ denom: "uakt", reason: "transfer", direction: "in", firstDay: "2026-12-01", lastDay: "2026-12-31" })).toEqual({
      denom: "uakt",
      reason: "transfer",
      direction: "in",
      from: "2026-12-01T00:00:00.000Z",
      to: "2027-01-01T00:00:00.000Z"
    });
  });

  it("leaves out what is not filtered", () => {
    expect(toActivityQuery({})).toEqual({});
  });
});

describe(collectActivity.name, () => {
  it("reads every page, empty ones included, until the activity ends", async () => {
    const readPage = vi
      .fn()
      .mockResolvedValueOnce({ changes: [changeOf({ height: 3 })], nextCursor: "3-0" })
      .mockResolvedValueOnce({ changes: [], nextCursor: "2-0" })
      .mockResolvedValueOnce({ changes: [changeOf({ height: 1 })], nextCursor: null });

    const { changes, isCut } = await collectActivity(readPage);

    expect(changes.map(({ height }) => height)).toEqual([3, 1]);
    expect(isCut).toBe(false);
    expect(readPage.mock.calls).toEqual([[undefined], ["3-0"], ["2-0"]]);
  });

  it("cuts the file at its limit and says so", async () => {
    const readPage = vi.fn().mockResolvedValue({ changes: Array.from({ length: 3000 }, () => changeOf({})), nextCursor: "1-0" });

    const { changes, isCut } = await collectActivity(readPage);

    expect(changes).toHaveLength(MAX_EXPORTED_CHANGES);
    expect(isCut).toBe(true);
    expect(readPage).toHaveBeenCalledTimes(4);
  });

  it("does not call a file cut when its last page just fills it", async () => {
    const readPage = vi.fn().mockResolvedValue({ changes: Array.from({ length: MAX_EXPORTED_CHANGES }, () => changeOf({})), nextCursor: null });

    expect((await collectActivity(readPage)).isCut).toBe(false);
  });

  it("stops looking when a filter matches too little", async () => {
    const readPage = vi.fn().mockResolvedValue({ changes: [], nextCursor: "1-0" });

    expect(await collectActivity(readPage)).toEqual({ changes: [], isCut: true });
    expect(readPage).toHaveBeenCalledTimes(40);
  });
});

describe(toActivityCsv.name, () => {
  it("writes one row per change with exact amounts", () => {
    const units = new Map([...BUILT_IN_UNITS, ["ibc/inj", { symbol: "INJ", decimals: 18, via: "Osmosis", priceUsd: undefined }] as const]);
    const csv = toActivityCsv(
      [
        changeOf({ amount: "-1500000", balanceAfter: "123456789012345678", counterparty: "akash1bob" }),
        changeOf({ amount: "5", balanceAfter: "2000000", denom: "uact", reason: "bme" }),
        changeOf({ amount: "7", balanceAfter: "7", denom: "ibc/unknown", reason: "ibc" }),
        changeOf({ amount: "1", balanceAfter: "2500000000000000000", denom: "ibc/inj", reason: "ibc" }),
        changeOf({ amount: "-20", balanceAfter: "0", reason: "genesis", datetime: null, txHash: null })
      ],
      units
    );

    expect(csv.split("\n")).toEqual([
      "Time (UTC),Block,Transaction,Type,Amount,Token,Balance after,Other account",
      "2026-12-22T00:00:00.000Z,10,AA,Transfer,-1.5,AKT,123456789012.345678,akash1bob",
      "2026-12-22T00:00:00.000Z,10,AA,AKT and ACT exchange,0.000005,ACT,2,",
      "2026-12-22T00:00:00.000Z,10,AA,Transfer with another chain,7,ibc/unknown,7,",
      "2026-12-22T00:00:00.000Z,10,AA,Transfer with another chain,0.000000000000000001,INJ (via Osmosis),2.5,",
      ",10,,Balance at genesis,-0.00002,AKT,0,",
      ""
    ]);
  });
});

function changeOf(input: Partial<BalanceChange>): BalanceChange {
  return {
    height: 10,
    datetime: "2026-12-22T00:00:00.000Z",
    txHash: "AA",
    denom: "uakt",
    amount: "1",
    balanceAfter: "1",
    reason: "transfer",
    counterparty: null,
    ...input
  };
}
