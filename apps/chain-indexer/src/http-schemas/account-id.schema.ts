/** Account ids are a Postgres serial, so a cursor holding a larger one would fail its integer cast instead of being refused. */
export const MAX_ACCOUNT_ID = 2_147_483_647;

/** A transaction's index in its block is a Postgres integer, so a larger one would fail its cast instead of being refused. */
export const MAX_TX_INDEX = 2_147_483_647;

/** Nineteen digits can still exceed a Postgres bigint, which would fail the cursor's cast instead of being refused. */
const MAX_BIGINT = 9_223_372_036_854_775_807n;

export function cursorPartsFitBigint(cursor: string, partIndexes: number[]): boolean {
  const parts = cursor.split("-");
  return partIndexes.every(index => /^\d+$/.test(parts[index] ?? "") && BigInt(parts[index]) <= MAX_BIGINT);
}
