import { sql } from "drizzle-orm";
import { pgTable, timestamp, unique, uuid, varchar } from "drizzle-orm/pg-core";

import { Organizations } from "@src/organization/model-schemas/organization/organization.schema";
import { Users } from "@src/user/model-schemas";

export const GithubInstallations = pgTable(
  "github_installations",
  {
    id: uuid("id")
      .primaryKey()
      .notNull()
      .default(sql`uuid_generate_v4()`),
    organizationId: uuid("organization_id")
      .references(() => Organizations.id, { onDelete: "cascade" })
      .notNull(),
    /** The member who proved access to the installation on GitHub when connecting it. */
    userId: uuid("user_id").references(() => Users.id, { onDelete: "set null" }),
    /** GitHub's own id for the installation, kept as text because it outgrows a 32-bit integer. */
    installationId: varchar("installation_id", { length: 32 }).notNull(),
    accountLogin: varchar("account_login", { length: 100 }).notNull(),
    accountType: varchar("account_type", { length: 20 }).notNull(),
    /** Set when GitHub reports the installation deleted, so its Apps show as disconnected instead of failing on every push. */
    removedAt: timestamp("removed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull()
  },
  table => ({
    organizationInstallationUnique: unique("github_installations_organization_id_installation_id_unique").on(table.organizationId, table.installationId)
  })
);
