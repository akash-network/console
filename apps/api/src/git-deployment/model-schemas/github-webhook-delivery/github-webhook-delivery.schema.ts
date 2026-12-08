import { index, pgTable, timestamp, varchar } from "drizzle-orm/pg-core";

/** One row per delivery GitHub made, so a redelivery of the same event is recognised and does nothing. */
export const GithubWebhookDeliveries = pgTable(
  "github_webhook_deliveries",
  {
    id: varchar("id", { length: 100 }).primaryKey().notNull(),
    event: varchar("event", { length: 50 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull()
  },
  table => [index("github_webhook_deliveries_created_at_idx").on(table.createdAt)]
);
