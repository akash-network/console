/** Account ids are a Postgres serial, so a cursor holding a larger one would fail its integer cast instead of being refused. */
export const MAX_ACCOUNT_ID = 2_147_483_647;
