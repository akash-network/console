import { UAKT_DENOM, USDC_IBC_DENOMS } from "@/config/denom.config";
import { formatAddress, formatCompact } from "@/lib/statsFormat/statsFormat";
import type { Token } from "@/services/explorer-api/explorer-api.service";

export interface Coin {
  denom: string;
  amount: string;
}

export interface TokenUnit {
  symbol: string;
  decimals: number;
  /** The chain that sent it to Akash, for a token of a chain further away: ATOM from Osmosis is not the ATOM from Cosmos Hub. */
  via: string | undefined;
  priceUsd: number | undefined;
}

export type TokenUnits = ReadonlyMap<string, TokenUnit>;

const MAX_FRACTION_DIGITS = 6;
const SMALLEST_SHOWN_AMOUNT = 10 ** -MAX_FRACTION_DIGITS;
const MIN_COMPACT_AMOUNT = 10_000;
const MAX_DENOM_LENGTH = 20;
const DOLLAR_TOKEN = { decimals: 6, via: undefined, priceUsd: 1 };

/** What goes by its name even while the list of tokens is missing. */
export const BUILT_IN_UNITS: TokenUnits = new Map<string, TokenUnit>([
  [UAKT_DENOM, { symbol: "AKT", decimals: 6, via: undefined, priceUsd: undefined }],
  ["uact", { symbol: "ACT", ...DOLLAR_TOKEN }],
  ...["uusdc", ...Object.values(USDC_IBC_DENOMS)].map(denom => [denom, { symbol: "USDC", ...DOLLAR_TOKEN }] as const)
]);

export function toTokenUnits(tokens: Token[]): TokenUnits {
  const units = new Map(BUILT_IN_UNITS);

  for (const { denom, symbol, decimals, route, priceUsd } of tokens) {
    if (symbol !== null && decimals !== null) {
      units.set(denom, { symbol, decimals, via: route.length > 1 ? route[0] : undefined, priceUsd: priceUsd ?? undefined });
    }
  }

  return units;
}

export function coinSymbol(denom: string, units = BUILT_IN_UNITS) {
  const unit = units.get(denom);

  return unit && (unit.via ? `${unit.symbol} (via ${unit.via})` : unit.symbol);
}

/** The token's symbol, or else enough of its denom to recognize it by. */
export function tokenLabel(denom: string, units = BUILT_IN_UNITS) {
  return coinSymbol(denom, units) ?? (denom.length > MAX_DENOM_LENGTH ? formatAddress(denom) : denom);
}

/** In the unit people count the token in; a token nobody names stays in its smallest unit. */
export function toWholeUnits({ denom, amount }: Coin, units = BUILT_IN_UNITS) {
  return Number(amount) / 10 ** (units.get(denom)?.decimals ?? 0);
}

export function formatCoin(coin: Coin, units = BUILT_IN_UNITS) {
  return `${formatWholeAmount(coin, units)} ${tokenLabel(coin.denom, units)}`;
}

/** To compare amounts by, without the token; the digits after the first two decimals only matter for less than one. */
export function formatCompactAmount(coin: Coin, units = BUILT_IN_UNITS) {
  const amount = toWholeUnits(coin, units);

  if (amount < 1) return formatWholeAmount(coin, units);

  return amount >= MIN_COMPACT_AMOUNT ? formatCompact(amount) : amount.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

/** Without the token, for where its name stands elsewhere. */
export function formatWholeAmount(coin: Coin, units = BUILT_IN_UNITS) {
  const amount = toWholeUnits(coin, units);
  if (amount !== 0 && Math.abs(amount) < SMALLEST_SHOWN_AMOUNT) return `${amount < 0 ? "-" : ""}< ${SMALLEST_SHOWN_AMOUNT.toFixed(MAX_FRACTION_DIGITS)}`;

  return amount.toLocaleString("en-US", { maximumFractionDigits: MAX_FRACTION_DIGITS });
}

/** With its sign, for an amount that came or went. */
export function formatCoinChange(coin: Coin, units = BUILT_IN_UNITS) {
  return `${coin.amount.startsWith("-") ? "" : "+"}${formatCoin(coin, units)}`;
}

/** Adds up amounts of the same denom, in the order each denom first appears; a transaction can name a fee that is not a number. */
export function sumCoins(coins: Coin[]): Coin[] {
  const totals = new Map<string, bigint>();

  for (const { denom, amount } of coins.filter(coin => /^\d+$/.test(coin.amount))) {
    totals.set(denom, (totals.get(denom) ?? BigInt(0)) + BigInt(amount));
  }

  return Array.from(totals, ([denom, total]) => ({ denom, amount: total.toString() }));
}

/** Reads the form amounts have in the chain's events, such as `25uakt,3uact`; empty for any other text. */
export function parseCoins(text: string): Coin[] {
  const coins = text.split(",").map(coin => coin.match(/^(\d+)([a-zA-Z][\w/:.-]*)$/));

  return coins.every(match => match !== null) ? coins.map(([, amount, denom]) => ({ amount, denom })) : [];
}

export function formatCoins(coins: Coin[], units = BUILT_IN_UNITS) {
  return coins.map(coin => formatCoin(coin, units)).join(", ");
}
