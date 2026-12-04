import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const signedTransactions = pgTable(
  "signed_transactions",
  {
    txHash: text("tx_hash").primaryKey(),
    signerAddress: text("signer_address").notNull(),
    signedAt: timestamp("signed_at", { withTimezone: true }).notNull().defaultNow()
  },
  table => ({
    signedAtIdx: index("idx_signed_transactions_signed_at").on(table.signedAt)
  })
);

export type SignedTransaction = typeof signedTransactions.$inferSelect;
