import { bigint, pgTable, timestamp, varchar } from "drizzle-orm/pg-core";

/** How far the chain has been compared with the signer's record; keyed by network because mainnet and sandbox share this database. */
export const SignedTransactionAuditCursors = pgTable("signed_transaction_audit_cursors", {
  network: varchar("network", { length: 32 }).primaryKey().notNull(),
  height: bigint("height", { mode: "number" }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull()
});
