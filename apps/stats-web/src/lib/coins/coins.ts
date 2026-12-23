import { UAKT_DENOM, USDC_IBC_DENOMS } from "@/config/denom.config";
import { udenomToDenom } from "@/lib/mathHelpers";

export interface Coin {
  denom: string;
  amount: string;
}

const SYMBOLS = new Map([[UAKT_DENOM, "AKT"], ["uact", "ACT"], ...Object.values(USDC_IBC_DENOMS).map(denom => [denom, "USDC"] as const)]);

export function coinSymbol(denom: string) {
  return SYMBOLS.get(denom);
}

export function formatCoin({ denom, amount }: Coin) {
  const symbol = coinSymbol(denom);

  return symbol
    ? `${udenomToDenom(amount).toLocaleString("en-US", { maximumFractionDigits: 6 })} ${symbol}`
    : `${Number(amount).toLocaleString("en-US")} ${denom}`;
}

export function formatCoins(coins: Coin[]) {
  return coins.map(formatCoin).join(", ");
}
