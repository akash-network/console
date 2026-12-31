import { sql } from "drizzle-orm";
import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { Users } from "@src/user/model-schemas/user/user.schema";

export const UserSignIns = pgTable(
  "user_sign_ins",
  {
    id: uuid("id")
      .primaryKey()
      .notNull()
      .default(sql`uuid_generate_v4()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => Users.id, { onDelete: "cascade" }),
    ip: text("ip"),
    countryCode: text("country_code"),
    regionCode: text("region_code"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull()
  },
  table => ({
    userIdCreatedAtIdx: index("user_sign_ins_user_id_created_at_idx").on(table.userId, table.createdAt.desc()),
    createdAtIdx: index("user_sign_ins_created_at_idx").on(table.createdAt)
  })
);
