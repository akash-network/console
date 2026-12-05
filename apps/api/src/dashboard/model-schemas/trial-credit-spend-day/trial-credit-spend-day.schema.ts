import { sql } from "drizzle-orm";
import { date, doublePrecision, pgTable, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";

/** Mainnet and sandbox share this database, so every row names the network whose chain it was computed from. */
export const TrialCreditSpendDays = pgTable(
  "trial_credit_spend_days",
  {
    id: uuid("id")
      .primaryKey()
      .notNull()
      .default(sql`uuid_generate_v4()`),
    network: varchar("network", { length: 16 }).notNull(),
    date: date("date", { mode: "string" }).notNull(),
    uusdSpent: doublePrecision("uusd_spent").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull()
  },
  table => ({
    networkDateUnique: uniqueIndex("trial_credit_spend_days_network_date_unique").on(table.network, table.date)
  })
);
