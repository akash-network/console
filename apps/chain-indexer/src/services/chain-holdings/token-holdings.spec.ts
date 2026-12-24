import { describe, expect, it } from "vitest";

import { subtractCoins, toTokenHoldings } from "@src/services/chain-holdings/token-holdings";

describe(toTokenHoldings.name, () => {
  it("adds up every part of every denom, by denom", () => {
    const tokens = toTokenHoldings({
      available: [
        { denom: "uact", amount: "7" },
        { denom: "uakt", amount: "100000000000000000001" }
      ],
      vesting: [{ denom: "uakt", amount: "20" }],
      delegated: [
        { denom: "uakt", amount: "300" },
        { denom: "uakt", amount: "4" }
      ],
      unbonding: [{ denom: "uakt", amount: "5000" }],
      rewards: [
        { denom: "uakt", amount: "60000" },
        { denom: "ibc/usdc", amount: "9" }
      ],
      commission: [{ denom: "uakt", amount: "700000" }]
    });

    expect(tokens).toEqual([
      { denom: "ibc/usdc", total: "9", available: "0", vesting: "0", delegated: "0", unbonding: "0", rewards: "9", commission: "0" },
      { denom: "uact", total: "7", available: "7", vesting: "0", delegated: "0", unbonding: "0", rewards: "0", commission: "0" },
      {
        denom: "uakt",
        total: "100000000000000765325",
        available: "100000000000000000001",
        vesting: "20",
        delegated: "304",
        unbonding: "5000",
        rewards: "60000",
        commission: "700000"
      }
    ]);
  });

  it("leaves out a denom the address holds none of", () => {
    expect(toTokenHoldings({ available: [], vesting: [{ denom: "uakt", amount: "0" }], delegated: [], unbonding: [], rewards: [], commission: [] })).toEqual(
      []
    );
  });
});

describe(subtractCoins.name, () => {
  it("keeps what is not spendable of each coin", () => {
    expect(
      subtractCoins(
        [
          { denom: "uakt", amount: "100" },
          { denom: "uact", amount: "3" }
        ],
        [{ denom: "uakt", amount: "40" }]
      )
    ).toEqual([
      { denom: "uakt", amount: "60" },
      { denom: "uact", amount: "3" }
    ]);
  });
});
