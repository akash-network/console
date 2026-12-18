import { describe, expect, it } from "vitest";

import { balanceSnapshotHeightOf, parseBalanceSnapshot } from "@src/genesis/balance-snapshot";

describe(parseBalanceSnapshot.name, () => {
  it("returns the chain id, height and balances of a snapshot whose balances add up to its supply", () => {
    const snapshot = parseBalanceSnapshot(rawSnapshot());

    expect(snapshot).toEqual({
      chainId: "akashnet-2",
      height: 5629650,
      balances: [
        {
          address: "akash1alice",
          coins: [
            { denom: "uakt", amount: "70" },
            { denom: "ibc/ATOM", amount: "3" }
          ]
        },
        { address: "akash1bob", coins: [{ denom: "uakt", amount: "30" }] }
      ]
    });
  });

  it("rejects balances that hold less of a denom than the supply", () => {
    const raw = rawSnapshot({ supply: [coin("uakt", "101"), coin("ibc/ATOM", "3")] });

    expect(() => parseBalanceSnapshot(raw)).toThrow("Balance snapshot holds 100 uakt but states a supply of 101");
  });

  it("rejects balances that hold more of a denom than the supply", () => {
    const raw = rawSnapshot({ supply: [coin("uakt", "99"), coin("ibc/ATOM", "3")] });

    expect(() => parseBalanceSnapshot(raw)).toThrow("Balance snapshot holds 100 uakt but states a supply of 99");
  });

  it("rejects a held denom the supply does not list", () => {
    const raw = rawSnapshot({ supply: [coin("uakt", "100")] });

    expect(() => parseBalanceSnapshot(raw)).toThrow("Balance snapshot holds 3 ibc/ATOM but states a supply of 0");
  });

  it("rejects a supply denom no balance holds", () => {
    const raw = rawSnapshot({ supply: [coin("uakt", "100"), coin("ibc/ATOM", "3"), coin("ibc/OSMO", "8")] });

    expect(() => parseBalanceSnapshot(raw)).toThrow("Balance snapshot holds 0 ibc/OSMO but states a supply of 8");
  });

  it("accepts a snapshot without balances or supply", () => {
    expect(parseBalanceSnapshot(rawSnapshot({ supply: [], balances: [] })).balances).toEqual([]);
  });

  it.each([
    ["an amount that is not a whole number", rawSnapshot({ supply: [coin("uakt", "100.5")] })],
    ["a negative amount", rawSnapshot({ supply: [coin("uakt", "-100")] })],
    ["an empty denom", rawSnapshot({ supply: [coin("", "100")] })],
    ["an empty address", rawSnapshot({ balances: [{ address: "", coins: [coin("uakt", "100")] }] })],
    ["an empty chain id", rawSnapshot({ chain_id: "" })],
    ["a height of zero", rawSnapshot({ height: 0 })],
    ["a fractional height", rawSnapshot({ height: 1.5 })]
  ])("rejects %s", (_case, raw) => {
    expect(() => parseBalanceSnapshot(raw)).toThrow();
  });

  function coin(denom: string, amount: string) {
    return { denom, amount };
  }

  function rawSnapshot(overrides?: Record<string, unknown>) {
    return {
      chain_id: "akashnet-2",
      height: 5629650,
      supply: [coin("uakt", "100"), coin("ibc/ATOM", "3")],
      balances: [
        { address: "akash1alice", coins: [coin("uakt", "70"), coin("ibc/ATOM", "3")] },
        { address: "akash1bob", coins: [coin("uakt", "30")] }
      ],
      ...overrides
    };
  }
});

describe(balanceSnapshotHeightOf.name, () => {
  it("names the block in which mainnet's bank module began emitting coin events", () => {
    expect(balanceSnapshotHeightOf("mainnet")).toBe(5_629_650);
  });

  it.each(["sandbox", "testnet"] as const)("has no height for %s, whose chain emitted coin events from its first block", network => {
    expect(balanceSnapshotHeightOf(network)).toBeNull();
  });
});
