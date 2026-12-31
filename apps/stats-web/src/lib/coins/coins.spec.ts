import { describe, expect, it } from "vitest";

import {
  BUILT_IN_UNITS,
  coinSymbol,
  formatCoin,
  formatCoinChange,
  formatCoins,
  formatCompactAmount,
  parseCoins,
  sumCoins,
  tokenLabel,
  toTokenUnits,
  toWholeUnits
} from "./coins";

import type { Token } from "@/services/explorer-api/explorer-api.service";

const UNNAMED_DENOM = "ibc/01A92F17D9A8F0DB5A67B3E8E340D59D1EC0C1C36B3C9A358758DB057ECF964A";

describe(formatCoin.name, () => {
  it.each([
    [{ denom: "uakt", amount: "495177000000" }, "495,177 AKT"],
    [{ denom: "uakt", amount: "1" }, "0.000001 AKT"],
    [{ denom: "uact", amount: "2500000" }, "2.5 ACT"],
    [{ denom: "uusdc", amount: "2500000" }, "2.5 USDC"],
    [{ denom: "ibc/170C677610AC31DF0904FFE09CD3B5C657492170E7E52372E48756B71E56F2F1", amount: "263775119968" }, "263,775.119968 USDC"],
    [{ denom: "ibc/UNKNOWN", amount: "1500" }, "1,500 ibc/UNKNOWN"],
    [{ denom: "uakt", amount: "0" }, "0 AKT"],
    [{ denom: "uakt", amount: "0.5" }, "< 0.000001 AKT"],
    [{ denom: "uakt", amount: "-0.5" }, "-< 0.000001 AKT"]
  ])("formats %j as %s", (coin, expected) => {
    expect(formatCoin(coin)).toBe(expected);
  });
});

describe(toTokenUnits.name, () => {
  it("names every token of the list and says which chain sent it when that is not the chain it is from", () => {
    const units = toTokenUnits([
      tokenOf({ denom: "ibc/far", symbol: "ATOM", decimals: 6, route: ["Osmosis", "Cosmos Hub"], priceUsd: 4 }),
      tokenOf({ denom: "ibc/near", symbol: "INJ", decimals: 18, route: ["Injective"] })
    ]);

    expect(units.get("ibc/far")).toEqual({ symbol: "ATOM", decimals: 6, via: "Osmosis", priceUsd: 4 });
    expect(units.get("ibc/near")).toEqual({ symbol: "INJ", decimals: 18, via: undefined, priceUsd: undefined });
    expect(units.get("uakt")).toBe(BUILT_IN_UNITS.get("uakt"));
    expect(
      formatCoins(
        [
          { denom: "ibc/far", amount: "1500000" },
          { denom: "ibc/near", amount: "2500000000000000000" }
        ],
        units
      )
    ).toBe("1.5 ATOM (via Osmosis), 2.5 INJ");
    expect(formatCoinChange({ denom: "ibc/far", amount: "-1500000" }, units)).toBe("-1.5 ATOM (via Osmosis)");
  });

  it("leaves a token without a name as it is, and lets the list rename a built-in one", () => {
    const units = toTokenUnits([
      tokenOf({ denom: "ibc/half", symbol: "HALF", decimals: null }),
      tokenOf({ denom: UNNAMED_DENOM }),
      tokenOf({ denom: "uusdc", symbol: "axlUSDC", decimals: 6 })
    ]);

    expect(units.has("ibc/half")).toBe(false);
    expect(units.has(UNNAMED_DENOM)).toBe(false);
    expect(coinSymbol("uusdc", units)).toBe("axlUSDC");
    expect(coinSymbol("uusdc")).toBe("USDC");
  });

  function tokenOf(input: Partial<Token>): Token {
    return {
      denom: "uakt",
      path: null,
      symbol: null,
      name: null,
      decimals: null,
      route: [],
      supply: "0",
      communityPool: "0",
      holders: null,
      priceUsd: null,
      ...input
    };
  }
});

describe(tokenLabel.name, () => {
  it("shortens a denom that is too long to read", () => {
    expect(tokenLabel(UNNAMED_DENOM)).toBe("ibc/01A92F17…CF964A");
    expect(tokenLabel("ibc/tokenof20letters")).toBe("ibc/tokenof20letters");
    expect(tokenLabel("ibc/tokenof21letterss")).toBe("ibc/tokenof2…tterss");
    expect(tokenLabel("uakt")).toBe("AKT");
  });
});

describe(toWholeUnits.name, () => {
  it("leaves an unnamed token in its smallest unit", () => {
    expect(toWholeUnits({ denom: "uakt", amount: "2500000" })).toBe(2.5);
    expect(toWholeUnits({ denom: UNNAMED_DENOM, amount: "2500000" })).toBe(2_500_000);
  });
});

describe(formatCompactAmount.name, () => {
  it.each([
    ["9999500000", "9,999.5"],
    ["1080660302", "1,080.66"],
    ["1000001", "1"],
    ["10000000000", "10.0K"],
    ["301133270000000", "301.13M"],
    ["12500", "0.0125"]
  ])("shows %s uakt as %s", (amount, expected) => {
    expect(formatCompactAmount({ denom: "uakt", amount })).toBe(expected);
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
