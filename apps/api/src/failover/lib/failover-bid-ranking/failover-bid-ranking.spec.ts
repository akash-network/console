import type { Bid } from "@akashnetwork/http-sdk";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { distanceInKm, isWithinPriceLimit, type ProviderProfile, rankFailoverBids } from "./failover-bid-ranking";

const PARIS = { lat: 48.8566, lon: 2.3522 };
const BRUSSELS = { lat: 50.8503, lon: 4.3517 };
const NEW_YORK = { lat: 40.7128, lon: -74.006 };
const TOKYO = { lat: 35.6762, lon: 139.6503 };

describe(rankFailoverBids.name, () => {
  it("puts the nearest provider first, whatever the price", () => {
    expect(
      rank({ providers: { tokyo: { location: TOKYO, price: 1 }, newYork: { location: NEW_YORK, price: 50 }, brussels: { location: BRUSSELS, price: 110 } } })
    ).toEqual(["brussels", "newYork", "tokyo"]);
  });

  it("lets the price decide between providers about as near", () => {
    expect(rank({ providers: { paris: { location: PARIS, price: 100 }, nearParis: { location: { lat: 49.5, lon: 2.5 }, price: 90 } } })).toEqual([
      "nearParis",
      "paris"
    ]);
  });

  it("leaves out bids more than 25% over the current price", () => {
    expect(rank({ providers: { atLimit: { price: 125 }, overLimit: { price: 125.01 } } })).toEqual(["atLimit"]);
  });

  it("leaves out providers that already failed this deployment", () => {
    expect(rank({ providers: { failed: {}, other: {} }, excludedProviders: ["failed"] })).toEqual(["other"]);
  });

  it("leaves out bids that are no longer open and providers it knows nothing about", () => {
    expect(rank({ providers: { closed: { state: "closed" }, unknown: { isUnknown: true }, open: {} } })).toEqual(["open"]);
  });

  it("keeps an audited deployment on audited providers", () => {
    expect(rank({ providers: { unaudited: { isAudited: false }, audited: {} } })).toEqual(["audited"]);
  });

  it("accepts any provider for a deployment on an unaudited one, or on one no longer registered", () => {
    const providers = { unaudited: { isAudited: false } };

    expect(rank({ providers, current: { isAudited: false } })).toEqual(["unaudited"]);
    expect(rank({ providers, current: null })).toEqual(["unaudited"]);
  });

  it("puts providers it can't place after those it can, cheapest first", () => {
    expect(
      rank({ providers: { pricey: { location: null, price: 90 }, cheap: { location: null, price: 80 }, tokyo: { location: TOKYO, price: 120 } } })
    ).toEqual(["tokyo", "cheap", "pricey"]);
  });

  it("goes by price alone when the current provider can't be placed", () => {
    expect(rank({ providers: { paris: { location: PARIS, price: 100 }, tokyo: { location: TOKYO, price: 90 } }, current: { location: null } })).toEqual([
      "tokyo",
      "paris"
    ]);
  });

  type BidderInput = { location?: ProviderProfile["location"]; price?: number; state?: Bid["bid"]["state"]; isAudited?: boolean; isUnknown?: boolean };

  function rank(input: { providers: Record<string, BidderInput>; current?: Partial<ProviderProfile> | null; excludedProviders?: string[] }) {
    const bidders = Object.entries(input.providers);

    return rankFailoverBids({
      bids: bidders.map(([provider, { price = 100, state = "open" }]) =>
        mock<Bid>({ bid: { id: { provider } as Bid["bid"]["id"], state, price: { denom: "uact", amount: String(price) } } as Bid["bid"] })
      ),
      current: input.current === null ? undefined : { owner: "current", location: PARIS, isAudited: true, ...input.current },
      currentPrice: { denom: "uact", amount: "100" },
      profiles: bidders.filter(([, { isUnknown }]) => !isUnknown).map(([owner, { location = PARIS, isAudited = true }]) => ({ owner, location, isAudited })),
      excludedProviders: input.excludedProviders ?? []
    }).map(({ bid }) => bid.id.provider);
  }
});

describe(isWithinPriceLimit.name, () => {
  it("refuses a price in another denomination", () => {
    expect(isWithinPriceLimit({ denom: "uakt", amount: "1" }, { denom: "uact", amount: "100" })).toBe(false);
  });
});

describe(distanceInKm.name, () => {
  it.each([
    { name: "Paris to New York", from: PARIS, to: NEW_YORK, km: 5837 },
    { name: "Paris to Brussels", from: PARIS, to: BRUSSELS, km: 264 },
    { name: "a place to itself", from: PARIS, to: PARIS, km: 0 }
  ])("measures $name", ({ from, to, km }) => {
    expect(Math.abs(distanceInKm(from, to) - km)).toBeLessThan(5);
  });
});
