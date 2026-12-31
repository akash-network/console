import { sql } from "drizzle-orm";
import { vi } from "vitest";

import type { ChainDatabase } from "@src/providers/db.provider";

interface RecordedStatementTimeouts {
  timeouts: string[];
  restore(): void;
}

/** Reads `statement_timeout` at the end of every transaction the database runs, inside it, so a spec can tell what bound the transaction's statements ran under. */
export function recordTransactionStatementTimeouts(db: ChainDatabase): RecordedStatementTimeouts {
  const transaction = db.transaction.bind(db);
  const timeouts: string[] = [];
  const spy = vi.spyOn(db, "transaction").mockImplementation((run, config) =>
    transaction(async tx => {
      const result = await run(tx);
      const [row] = await tx.execute<{ statement_timeout: string }>(sql`SHOW statement_timeout`);
      timeouts.push(row.statement_timeout);
      return result;
    }, config)
  );
  return { timeouts, restore: () => spy.mockRestore() };
}
