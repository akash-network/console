import type { LeaseTotal } from "@/services/explorer-api/explorer-api.service";

const SECONDS_PER_BLOCK = 6.098;
const DAYS_PER_MONTH = 30.437;
const BLOCKS_PER_MONTH = (DAYS_PER_MONTH * 86_400) / SECONDS_PER_BLOCK;

/** What the active leases add up to over an average month, or null when none is active. */
export function toMonthlyCoin({ activeLeases, amountPerBlock, denom }: LeaseTotal) {
  return activeLeases > 0 ? { denom, amount: String(Math.round(Number(amountPerBlock) * BLOCKS_PER_MONTH)) } : null;
}
