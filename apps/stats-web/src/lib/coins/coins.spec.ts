import { describe, expect, it } from "vitest";

import { formatCoin, formatCoinChange, formatCoins, parseCoins, sumCoins } from "./coins";

describe(formatCoin.name, () => {
  it.each([
    [{ denom: "uakt", amount: "495177000000" }, "495,177 AKT"],
    [{ denom: "uakt", amount: "1" }, "0.000001 AKT"],
    [{ denom: "uact", amount: "2500000" }, "2.5 ACT"],
    [{ denom: "uusdc", amount: "2500000" }, "2.5 USDC"],
    [{ denom: "ibc/170C677610AC31DF0904FFE09CD3B5C657492170E7E52372E48756B71E56F2F1", amount: "263775119968" }, "263,775.119968 USDC"],
    [{ denom: "ibc/UNKNOWN", amount: "1500" }, "1,500 ibc/UNKNOWN"]
  ])("formats %j as %s", (coin, expected) => {
    expect(formatCoin(coin)).toBe(expected);
  });
});

describe(formatCoinChange.name, () => {
  it("shows whether the amount came or went", () => {
    expect(formatCoinChange({ denom: "uakt", amount: "2500000" })).toBe("+2.5 AKT");
    expect(formatCoinChange({ denom: "uakt", amount: "-2500000" })).toBe("-2.5 AKT");
  });
});

describe(sumCoins.name, () => {
  it("leaves out an amount that is not a number", () => {
    expect(
      sumCoins([
        { denom: "uakt", amount: "NaN" },
        { denom: "uakt", amount: "2" }
      ])
    ).toEqual([{ denom: "uakt", amount: "2" }]);
  });

  it("adds up amounts of the same denom, too large ones included", () => {
    const fees = [
      { denom: "uakt", amount: "9007199254740993" },
      { denom: "uact", amount: "5" },
      { denom: "uakt", amount: "2" }
    ];

    expect(sumCoins(fees)).toEqual([
      { denom: "uakt", amount: "9007199254740995" },
      { denom: "uact", amount: "5" }
    ]);
  });
});

describe(formatCoins.name, () => {
  it("lists every coin", () => {
    expect(
      formatCoins([
        { denom: "uakt", amount: "1000000" },
        { denom: "uact", amount: "2000000" }
      ])
    ).toBe("1 AKT, 2 ACT");
  });
});

describe(parseCoins.name, () => {
  it("reads the amounts of an event", () => {
    expect(parseCoins("25uakt,3ibc/170C67,1factory/a:b.c-d")).toEqual([
      { denom: "uakt", amount: "25" },
      { denom: "ibc/170C67", amount: "3" },
      { denom: "factory/a:b.c-d", amount: "1" }
    ]);
  });

  it("is empty for any other text", () => {
    for (const text of ["", "uakt", "25", "25uakt,", "25 uakt", "x25uakt", "25uakt!"]) {
      expect(parseCoins(text)).toEqual([]);
    }
  });
});
