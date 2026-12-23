import type { Token } from "@/services/explorer-api/explorer-api.service";

export interface TokenListRow {
  token: Token;
  valueUsd: number | undefined;
}

/** The tokens there are on Akash now: the most valuable first, then those without a price by how many accounts hold them. */
export function toTokenListRows(tokens: Token[]): TokenListRow[] {
  return tokens
    .filter(isOnAkash)
    .map(token => ({ token, valueUsd: toSupplyValue(token) }))
    .sort((a, b) => (b.valueUsd ?? -1) - (a.valueUsd ?? -1) || (b.token.holders ?? 0) - (a.token.holders ?? 0));
}

export function isOnAkash({ supply }: Token) {
  return supply !== "0";
}

export function toSupplyValue({ supply, decimals, priceUsd }: Token): number | undefined {
  return decimals === null || priceUsd === null ? undefined : (Number(supply) / 10 ** decimals) * priceUsd;
}

export function searchTokenRows(rows: TokenListRow[], search: string): TokenListRow[] {
  const wanted = search.trim().toLowerCase();

  return rows.filter(({ token: { symbol, name, denom, path, route } }) =>
    [symbol, name, denom, path, ...route].some(text => text?.toLowerCase().includes(wanted))
  );
}

/** What all tokens from other chains are worth together, as far as they have a price. */
export function sumArrivedValue(rows: TokenListRow[]): number {
  return rows.filter(({ token }) => token.route.length > 0).reduce((total, { valueUsd }) => total + (valueUsd ?? 0), 0);
}

/** From the chain a token is from up to Akash. */
export function toJourney({ route }: Token): string[] {
  return [...route].reverse().concat("Akash");
}

/** AKT that left and came back through another chain is a token of its own, which pays no fees and cannot be staked. */
export function isReturnedAkt({ route }: Token) {
  return route.at(-1) === "Akash";
}
