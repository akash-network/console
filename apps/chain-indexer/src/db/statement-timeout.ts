import { sql } from "drizzle-orm";

import type { ChainTransaction } from "@src/providers/db.provider";

/** Raises or lowers the statement timeout for the rest of the transaction only, so the pooled connection goes back with the session default. */
export async function setTransactionStatementTimeout(tx: ChainTransaction, timeoutMs: number): Promise<void> {
  await tx.execute(sql`SELECT set_config('statement_timeout', ${String(timeoutMs)}, true)`);
}
