import { describe, expect, it } from "vitest";

import { isReturnedAkt, searchTokenRows, sumArrivedValue, toJourney, toSupplyValue, toTokenListRows } from "./tokenRows";

import type { Token } from "@/services/explorer-api/explorer-api.service";

const AKT = tokenOf({ denom: "uakt", symbol: "AKT", name: "Akash Network", decimals: 6, supply: "2000000", priceUsd: 0.5, holders: 9 });
const ATOM = tokenOf({
  denom: "ibc/ATOM",
  path: "transfer/channel-9/transfer/channel-0/uatom",
  symbol: "ATOM",
  name: "Cosmos Hub Atom",
  decimals: 6,
  route: ["Osmosis", "Cosmos Hub"],
  supply: "3000000",
  priceUsd: 4,
  holders: 2
});
const UNPRICED = tokenOf({ denom: "ibc/FLIX", symbol: "FLIX", decimals: 6, route: ["OmniFlix"], supply: "5", holders: 5 });
const UNNAMED = tokenOf({ denom: "ibc/NONE", supply: "7", holders: 40 });
const GONE = tokenOf({ denom: "ibc/GONE", symbol: "GONE", decimals: 6, supply: "0", priceUsd: 1 });

describe(toTokenListRows.name, () => {
  it("lists the most valuable first, then the most held, without the tokens that left", () => {
    const rows = toTokenListRows([UNPRICED, GONE, AKT, UNNAMED, ATOM, tokenOf({ denom: "ibc/NEW", supply: "1" })]);

    expect(rows.map(({ token, valueUsd }) => [token.denom, valueUsd])).toEqual([
      ["ibc/ATOM", 12],
      ["uakt", 1],
      ["ibc/NONE", undefined],
      ["ibc/FLIX", undefined],
      ["ibc/NEW", undefined]
    ]);
  });
});

describe(toSupplyValue.name, () => {
  it("has no value without a price or a known unit", () => {
    expect(toSupplyValue(AKT)).toBe(1);
    expect(toSupplyValue(UNPRICED)).toBeUndefined();
    expect(toSupplyValue({ ...AKT, decimals: null })).toBeUndefined();
  });
});

describe(searchTokenRows.name, () => {
  it.each([
    ["atom", ["ibc/ATOM"]],
    [" AKASH net ", ["uakt"]],
    ["osmosis", ["ibc/ATOM"]],
    ["ibc/none", ["ibc/NONE"]],
    ["channel-9", ["ibc/ATOM"]],
    ["", ["ibc/ATOM", "uakt", "ibc/NONE"]],
    ["nothing like it", []]
  ])("finds %j by symbol, name, chain, denom or path", (search, expected) => {
    const rows = toTokenListRows([AKT, ATOM, UNNAMED]);

    expect(searchTokenRows(rows, search).map(({ token }) => token.denom)).toEqual(expected);
  });
});

describe(sumArrivedValue.name, () => {
  it("counts only tokens from other chains that have a price", () => {
    expect(sumArrivedValue(toTokenListRows([AKT, ATOM, { ...ATOM, denom: "ibc/ATOM2" }, UNPRICED]))).toBe(24);
  });

  it("has no value rather than zero when none of them has a price", () => {
    expect(sumArrivedValue(toTokenListRows([AKT, UNPRICED]))).toBeUndefined();
  });
});

describe(toJourney.name, () => {
  it("runs from the chain a token is from to Akash", () => {
    expect(toJourney(ATOM)).toEqual(["Cosmos Hub", "Osmosis", "Akash"]);
    expect(ATOM.route).toEqual(["Osmosis", "Cosmos Hub"]);
  });
});

describe(isReturnedAkt.name, () => {
  it("tells AKT that came back another way from AKT that never left", () => {
    expect(isReturnedAkt(tokenOf({ route: ["Osmosis", "Akash"] }))).toBe(true);
    expect(isReturnedAkt(ATOM)).toBe(false);
    expect(isReturnedAkt(AKT)).toBe(false);
  });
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
