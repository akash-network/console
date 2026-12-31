import { integer, pgTable, primaryKey, timestamp, uuid } from "drizzle-orm/pg-core";

import { Users } from "@src/user/model-schemas";

/** One row per person and year keeps the recap a once-a-year email however often the send is queued again. */
export const YearRecapSends = pgTable(
  "year_recap_sends",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => Users.id, { onDelete: "cascade" }),
    year: integer("year").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull()
  },
  table => ({
    pk: primaryKey({ columns: [table.userId, table.year] })
  })
);
