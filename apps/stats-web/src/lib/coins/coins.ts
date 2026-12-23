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

export function formatCoins(coins: Coin[]) {
  return coins.map(formatCoin).join(", ");
}
