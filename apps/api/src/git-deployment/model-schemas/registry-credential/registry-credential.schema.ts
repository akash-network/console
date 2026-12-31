import { sql } from "drizzle-orm";
import { index, pgTable, timestamp, uuid, varchar } from "drizzle-orm/pg-core";

import { Apps } from "../app/app.schema";

/** A Basic credential an App's deployment pulls its image with; only the secret's SHA-256 is kept, since the secret itself lives in the deployment's sealed SDL. */
export const RegistryCredentials = pgTable(
  "registry_credentials",
  {
    id: uuid("id")
      .primaryKey()
      .notNull()
      .default(sql`uuid_generate_v4()`),
    appId: uuid("app_id")
      .references(() => Apps.id, { onDelete: "cascade" })
      .notNull(),
    secretHash: varchar("secret_hash", { length: 64 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true })
  },
  table => [index("registry_credentials_app_id_idx").on(table.appId)]
);
