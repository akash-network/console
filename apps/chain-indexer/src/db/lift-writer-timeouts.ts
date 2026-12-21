import { sql } from "drizzle-orm";

import type { ChainTransaction } from "@src/providers/db.provider";

/** Maintenance that legitimately runs for hours, or queues behind another pod's maintenance, lifts the writer session bounds for its own transaction only. */
export async function liftWriterTimeouts(tx: ChainTransaction): Promise<void> {
  await tx.execute(sql`SET LOCAL statement_timeout = 0`);
  await tx.execute(sql`SET LOCAL lock_timeout = 0`);
}

/** A transaction that loads data from the archive or RPC between statements sits idle meanwhile, which the writer idle-in-transaction bound would otherwise end. */
export async function allowIdleInTransaction(tx: ChainTransaction): Promise<void> {
  await tx.execute(sql`SET LOCAL idle_in_transaction_session_timeout = 0`);
}
