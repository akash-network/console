import { UAKT_DENOM, USDC_IBC_DENOMS } from "@/config/denom.config";
import { udenomToDenom } from "@/lib/mathHelpers";

export interface Coin {
  denom: string;
  amount: string;
}

const SYMBOLS = new Map([[UAKT_DENOM, "AKT"], ["uact", "ACT"], ["uusdc", "USDC"], ...Object.values(USDC_IBC_DENOMS).map(denom => [denom, "USDC"] as const)]);

export function coinSymbol(denom: string) {
  return SYMBOLS.get(denom);
}

export function formatCoin({ denom, amount }: Coin) {
  const symbol = coinSymbol(denom);

  return symbol
    ? `${udenomToDenom(amount).toLocaleString("en-US", { maximumFractionDigits: 6 })} ${symbol}`
    : `${Number(amount).toLocaleString("en-US")} ${denom}`;
}

/** With its sign, for an amount that came or went. */
export function formatCoinChange(coin: Coin) {
  return `${coin.amount.startsWith("-") ? "" : "+"}${formatCoin(coin)}`;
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

export function formatCoins(coins: Coin[]) {
  return coins.map(formatCoin).join(", ");
}
