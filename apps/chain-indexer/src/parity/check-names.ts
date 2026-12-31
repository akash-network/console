export const PARITY_CHECK_NAMES = ["daily-counts", "active-sets", "balances", "http", "providers"] as const;

export type ParityCheckName = (typeof PARITY_CHECK_NAMES)[number];

/** The checks an empty `PARITY_CHECKS` runs; `providers` needs provider-inventory's read API, so it only runs when named. */
export const DEFAULT_PARITY_CHECKS: readonly ParityCheckName[] = ["daily-counts", "active-sets", "balances", "http"];
