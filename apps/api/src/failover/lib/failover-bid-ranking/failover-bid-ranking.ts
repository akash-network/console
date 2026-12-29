import type { Bid } from "@akashnetwork/http-sdk";

const EARTH_RADIUS_KM = 6371;
/** Providers this close to each other serve users alike, so price decides between them. */
const NEAR_TIE_KM = 250;
export const MAX_PRICE_INCREASE_RATIO = 0.25;

export type ProviderProfile = { owner: string; location: { lat: number; lon: number } | null; isAudited: boolean };

export type LeasePrice = Bid["bid"]["price"];

export type FailoverBidRanking = {
  bids: Bid[];
  /** The provider the deployment moves away from, undefined once it is no longer registered. */
  current: ProviderProfile | undefined;
  currentPrice: LeasePrice;
  profiles: ProviderProfile[];
  excludedProviders: readonly string[];
};

/** The bids a deployment may move to, best first: nearest to where it runs now, with the cheaper one first among neighbours. */
export function rankFailoverBids({ bids, current, currentPrice, profiles, excludedProviders }: FailoverBidRanking): Bid[] {
  const profileByOwner = new Map(profiles.map(profile => [profile.owner, profile]));

  return bids
    .flatMap(bid => {
      const profile = profileByOwner.get(bid.bid.id.provider);
      if (!profile || !isSuitable(bid, profile)) return [];

      return [{ bid, distanceBand: distanceBandBetween(current, profile), price: Number(bid.bid.price.amount) }];
    })
    .sort((a, b) => compareBands(a.distanceBand, b.distanceBand) || a.price - b.price)
    .map(({ bid }) => bid);

  function isSuitable({ bid }: Bid, profile: ProviderProfile): boolean {
    return (
      bid.state === "open" &&
      !excludedProviders.includes(bid.id.provider) &&
      isWithinPriceLimit(bid.price, currentPrice) &&
      (profile.isAudited || !current?.isAudited)
    );
  }
}

export function isWithinPriceLimit(price: LeasePrice, currentPrice: LeasePrice): boolean {
  return price.denom === currentPrice.denom && Number(price.amount) <= Number(currentPrice.amount) * (1 + MAX_PRICE_INCREASE_RATIO);
}

/** Infinity when either place is unknown, so a provider that can't be placed comes after every one that can. */
function distanceBandBetween(from: ProviderProfile | undefined, to: ProviderProfile): number {
  if (!from?.location || !to.location) return Infinity;

  return Math.floor(distanceInKm(from.location, to.location) / NEAR_TIE_KM);
}

function compareBands(a: number, b: number): number {
  return a === b ? 0 : a - b;
}

export function distanceInKm(from: { lat: number; lon: number }, to: { lat: number; lon: number }): number {
  const latDelta = toRadians(to.lat - from.lat);
  const lonDelta = toRadians(to.lon - from.lon);
  const chord = Math.sin(latDelta / 2) ** 2 + Math.cos(toRadians(from.lat)) * Math.cos(toRadians(to.lat)) * Math.sin(lonDelta / 2) ** 2;

  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(chord)));
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}
