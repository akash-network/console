import { describe, expect, it } from "vitest";

import { sumUsd, toHoldingShares, toReleasedShare, toTokenRows, toUsd, toVestingReleases } from "./addressHoldings";

import { BUILT_IN_UNITS } from "@/lib/coins/coins";
import type { AddressToken, AddressVesting } from "@/services/explorer-api/explorer-api.service";

const AKT_PRICE = 0.5;
const ATOM = { symbol: "ATOM", decimals: 6, via: "Osmosis", priceUsd: 4 };
const FLIX = { symbol: "FLIX", decimals: 6, via: undefined, priceUsd: undefined };
const UNITS = new Map([...BUILT_IN_UNITS, ["ibc/atom", ATOM] as const, ["ibc/flix", FLIX] as const]);

describe(toUsd.name, () => {
  it("values AKT at the price of the site and any other token at its own", () => {
    expect(toUsd({ denom: "uakt", amount: "3000000" }, AKT_PRICE)).toBe(1.5);
    expect(toUsd({ denom: "uact", amount: "3000000" }, undefined, UNITS)).toBe(3);
    expect(toUsd({ denom: "ibc/atom", amount: "500000" }, AKT_PRICE, UNITS)).toBe(2);
  });

  it("has no value for a token without a known price", () => {
    expect(toUsd({ denom: "uakt", amount: "3000000" }, undefined)).toBeUndefined();
    expect(toUsd({ denom: "ibc/unknown", amount: "3000000" }, AKT_PRICE, UNITS)).toBeUndefined();
    expect(toUsd({ denom: "ibc/flix", amount: "3000000" }, AKT_PRICE, UNITS)).toBeUndefined();
    expect(toUsd({ denom: "uact", amount: "3000000" }, AKT_PRICE)).toBeUndefined();
  });
});

describe(toHoldingShares.name, () => {
  it("gives each part's share of the total, in reading order", () => {
    const token = tokenOf({ total: "200", available: "20", delegated: "100", unbonding: "40", rewards: "10", commission: "10", vesting: "20" });

    expect(toHoldingShares(token)).toEqual([
      { part: "available", label: "Available", amount: "20", share: 0.1 },
      { part: "delegated", label: "Delegated", amount: "100", share: 0.5 },
      { part: "unbonding", label: "Unbonding", amount: "40", share: 0.2 },
      { part: "rewards", label: "Rewards", amount: "10", share: 0.05 },
      { part: "commission", label: "Commission", amount: "10", share: 0.05 },
      { part: "vesting", label: "Vesting", amount: "20", share: 0.1 }
    ]);
  });

  it("gives no shares of nothing", () => {
    expect(toHoldingShares(tokenOf({ total: "0" })).every(({ share }) => share === 0)).toBe(true);
  });
});

describe(toTokenRows.name, () => {
  it("lists the most valuable token first and the ones without a price last", () => {
    const rows = toTokenRows(
      [tokenOf({ denom: "ibc/unknown", total: "9" }), tokenOf({ denom: "uact", total: "2000000" }), tokenOf({ denom: "uakt", total: "10000000" })],
      AKT_PRICE,
      UNITS
    );

    expect(rows).toEqual([
      { denom: "uakt", unit: UNITS.get("uakt"), total: "10000000", usd: 5 },
      { denom: "uact", unit: UNITS.get("uact"), total: "2000000", usd: 2 },
      { denom: "ibc/unknown", unit: undefined, total: "9", usd: undefined }
    ]);
    expect(sumUsd(rows)).toBe(7);
  });

  it("has no total while no token has a price", () => {
    expect(sumUsd(toTokenRows([tokenOf({ total: "10" })], undefined, UNITS))).toBeUndefined();
  });
});

describe(toVestingReleases.name, () => {
  it("tells the releases that happened from the ones to come", () => {
    const coins = [{ denom: "uakt", amount: "5" }];
    const releases = ["2026-01-01T00:00:00.000Z", "2026-06-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"].map(time => ({ time, coins }));

    expect(toVestingReleases(vestingOf({ releases }), Date.UTC(2026, 5, 1))).toEqual([
      { time: Date.UTC(2026, 0, 1), coins, isReleased: true },
      { time: Date.UTC(2026, 5, 1), coins, isReleased: true },
      { time: Date.UTC(2027, 0, 1), coins, isReleased: false }
    ]);
  });
});

describe(toReleasedShare.name, () => {
  it("measures what is released of the original vesting", () => {
    const original = [
      { denom: "uakt", amount: "400" },
      { denom: "uact", amount: "1" }
    ];

    expect(
      toReleasedShare(
        vestingOf({
          original,
          unreleased: [
            { denom: "uact", amount: "1" },
            { denom: "uakt", amount: "100" }
          ]
        })
      )
    ).toBe(0.75);
    expect(toReleasedShare(vestingOf({ original, unreleased: [] }))).toBe(1);
    expect(toReleasedShare(vestingOf({ original: [], unreleased: [] }))).toBe(1);
  });
});

function tokenOf(input: Partial<AddressToken>): AddressToken {
  return { denom: "uakt", total: "0", available: "0", vesting: "0", delegated: "0", unbonding: "0", rewards: "0", commission: "0", ...input };
}

function vestingOf(input: Partial<AddressVesting>): AddressVesting {
  return { kind: "periodic", original: [], unreleased: [], startTime: null, endTime: null, releases: [], ...input };
}
