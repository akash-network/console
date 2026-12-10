import { sql } from "drizzle-orm";
import { bigint, date, integer, pgTable, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";

/** Mainnet and sandbox share this database, so every row names the network whose chain it was read from. */
export const FrozenWalletDays = pgTable(
  "frozen_wallet_days",
  {
    id: uuid("id")
      .primaryKey()
      .notNull()
      .default(sql`uuid_generate_v4()`),
    network: varchar("network", { length: 16 }).notNull(),
    date: date("date", { mode: "string" }).notNull(),
    walletCount: integer("wallet_count").notNull(),
    ownerFrozenWalletCount: integer("owner_frozen_wallet_count").notNull(),
    liquidUakt: bigint("liquid_uakt", { mode: "number" }).notNull(),
    stakedUakt: bigint("staked_uakt", { mode: "number" }).notNull(),
    unbondingUakt: bigint("unbonding_uakt", { mode: "number" }).notNull(),
    heldUakt: bigint("held_uakt", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull()
  },
  table => ({
    networkDateUnique: uniqueIndex("frozen_wallet_days_network_date_unique").on(table.network, table.date)
  })
);
