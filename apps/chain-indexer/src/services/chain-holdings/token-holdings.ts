import type { FeeCoin } from "@src/db/schema";
import type { AddressToken } from "@src/http-schemas/address-holdings.schema";

const HOLDING_PARTS = ["available", "vesting", "delegated", "unbonding", "rewards", "commission"] as const;

type HoldingPart = (typeof HOLDING_PARTS)[number];

/** Totals each denom over the places an address can hold it, so a token's parts always add up to its total. */
export function toTokenHoldings(coinsByPart: Record<HoldingPart, FeeCoin[]>): AddressToken[] {
  const amounts = new Map<string, Record<HoldingPart, bigint>>();

  for (const part of HOLDING_PARTS) {
    for (const { denom, amount } of coinsByPart[part]) {
      const token = amounts.get(denom) ?? { available: 0n, vesting: 0n, delegated: 0n, unbonding: 0n, rewards: 0n, commission: 0n };
      token[part] += BigInt(amount);
      amounts.set(denom, token);
    }
  }

  return [...amounts]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([denom, parts]) => ({
      denom,
      total: HOLDING_PARTS.reduce((sum, part) => sum + parts[part], 0n).toString(),
      available: parts.available.toString(),
      vesting: parts.vesting.toString(),
      delegated: parts.delegated.toString(),
      unbonding: parts.unbonding.toString(),
      rewards: parts.rewards.toString(),
      commission: parts.commission.toString()
    }))
    .filter(({ total }) => total !== "0");
}

/** The coins of `all` that `spendable` leaves out. */
export function subtractCoins(all: FeeCoin[], spendable: FeeCoin[]): FeeCoin[] {
  const spendableByDenom = new Map(spendable.map(({ denom, amount }) => [denom, BigInt(amount)]));
  return all.map(({ denom, amount }) => ({ denom, amount: (BigInt(amount) - (spendableByDenom.get(denom) ?? 0n)).toString() }));
}
