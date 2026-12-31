import { sql } from "drizzle-orm";
import { jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { Organizations } from "@src/organization/model-schemas/organization/organization.schema";
import { Users } from "@src/user/model-schemas/user/user.schema";

export type CloudflareZone = { id: string; name: string };

export const CloudflareConnections = pgTable("cloudflare_connections", {
  id: uuid("id")
    .primaryKey()
    .notNull()
    .default(sql`uuid_generate_v4()`),
  organizationId: uuid("organization_id")
    .references(() => Organizations.id, { onDelete: "cascade" })
    .notNull()
    .unique(),
  connectedByUserId: uuid("connected_by_user_id").references(() => Users.id, { onDelete: "set null" }),
  /** Sealed under the organization's data key before it reaches a query, because query parameters are logged. */
  sealedToken: text("sealed_token").notNull(),
  /** The only zones Console writes to, even if the token is later given more on Cloudflare. */
  zones: jsonb("zones").$type<CloudflareZone[]>().notNull(),
  tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
  /** Set only when the owner authorized Console on Cloudflare; `sealedToken` is then a short-lived token this one renews. */
  sealedRefreshToken: text("sealed_refresh_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
  /** When Cloudflare stopped honoring the authorization, so the organization has to connect again. */
  refusedAt: timestamp("refused_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull()
});
