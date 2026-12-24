/** The chain caps gas at uint64 and Akash sets no block gas limit, so a proposer can include an absurd gas_wanted; clamping keeps it inside a bigint column. */
export function parseGas(raw: string | undefined): number {
  return Math.min(Number(raw ?? "0"), Number.MAX_SAFE_INTEGER);
}
