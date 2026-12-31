import { UAKT_DENOM } from "@/config/denom.config";
import type { Coin, TokenUnit, TokenUnits } from "@/lib/coins/coins";
import { toWholeUnits } from "@/lib/coins/coins";
import type { AddressToken, AddressVesting } from "@/services/explorer-api/explorer-api.service";

export const HOLDING_PARTS = [
  { part: "available", label: "Available" },
  { part: "delegated", label: "Delegated" },
  { part: "unbonding", label: "Unbonding" },
  { part: "rewards", label: "Rewards" },
  { part: "commission", label: "Commission" },
  { part: "vesting", label: "Vesting" }
] as const;

export type HoldingPart = (typeof HOLDING_PARTS)[number]["part"];

export interface HoldingShare {
  part: HoldingPart;
  label: string;
  amount: string;
  share: number;
}

export interface TokenRow {
  denom: string;
  unit: TokenUnit | undefined;
  total: string;
  usd: number | undefined;
}

export interface VestingRelease {
  time: number;
  coins: Coin[];
  isReleased: boolean;
}

/** AKT at the price the whole site shows; a token without a known price has no value rather than a zero one. */
export function toUsd(coin: Coin, aktPrice: number | undefined, units?: TokenUnits): number | undefined {
  const price = coin.denom === UAKT_DENOM ? aktPrice : units?.get(coin.denom)?.priceUsd;

  return price === undefined ? undefined : toWholeUnits(coin, units) * price;
}

export function toHoldingShares(token: AddressToken): HoldingShare[] {
  const total = Number(token.total);

  return HOLDING_PARTS.map(({ part, label }) => ({ part, label, amount: token[part], share: total > 0 ? Number(token[part]) / total : 0 }));
}

/** The most valuable first, then the tokens nobody quotes a price for. */
export function toTokenRows(tokens: AddressToken[], aktPrice: number | undefined, units: TokenUnits): TokenRow[] {
  return tokens
    .map(({ denom, total }) => ({ denom, unit: units.get(denom), total, usd: toUsd({ denom, amount: total }, aktPrice, units) }))
    .sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1));
}

export function sumUsd(rows: TokenRow[]): number | undefined {
  const known = rows.flatMap(({ usd }) => usd ?? []);

  return known.length > 0 ? known.reduce((sum, usd) => sum + usd, 0) : undefined;
}

export function toVestingReleases({ releases }: AddressVesting, now: number): VestingRelease[] {
  return releases.map(({ time, coins }) => ({ time: Date.parse(time), coins, isReleased: Date.parse(time) <= now }));
}

/** How much of the original vesting is released, from 0 to 1, by its first denom since a schedule releases them all together. */
export function toReleasedShare({ original, unreleased }: AddressVesting): number {
  const [coin] = original;
  const held = unreleased.find(({ denom }) => denom === coin?.denom);

  return coin ? 1 - Number(held?.amount ?? 0) / Number(coin.amount) : 1;
}
