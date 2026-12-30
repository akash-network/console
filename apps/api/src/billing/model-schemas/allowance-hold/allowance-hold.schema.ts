import { index, integer, pgEnum, pgTable, timestamp, uuid } from "drizzle-orm/pg-core";

export const allowanceHoldKindEnum = pgEnum("allowance_hold_kind", ["deposit", "grant"]);

export type AllowanceHoldKind = (typeof allowanceHoldKindEnum.enumValues)[number];

/** Has no foreign key to the wallet, because a settlement waits for deposits while it locks the wallet row and the key check of a new hold would wait for it in turn. */
export const AllowanceHolds = pgTable(
  "allowance_holds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    walletId: integer("wallet_id").notNull(),
    kind: allowanceHoldKindEnum("kind").notNull(),
    /** Past this the transaction signed under the hold can no longer land, whatever became of its process. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    releasedAt: timestamp("released_at", { withTimezone: true })
  },
  table => [index("allowance_holds_wallet_id_idx").on(table.walletId)]
);
