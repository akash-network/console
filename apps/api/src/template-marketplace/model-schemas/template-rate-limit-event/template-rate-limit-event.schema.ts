import { sql } from "drizzle-orm";
import { index, pgEnum, pgTable, timestamp, uuid } from "drizzle-orm/pg-core";

import { Organizations } from "@src/organization/model-schemas/organization/organization.schema";
import { Users } from "@src/user/model-schemas/user/user.schema";

export const templateRateLimitedActionEnum = pgEnum("template_rate_limited_action", ["create", "version", "publish", "report"]);

export type RateLimitedTemplateAction = (typeof templateRateLimitedActionEnum.enumValues)[number];

/** Append-only, so deleting what an action wrote never gives the action back; rows outside every window are pruned. */
export const TemplateRateLimitEvents = pgTable(
  "template_rate_limit_events",
  {
    id: uuid("id")
      .primaryKey()
      .notNull()
      .default(sql`uuid_generate_v4()`),
    action: templateRateLimitedActionEnum("action").notNull(),
    userId: uuid("user_id")
      .references(() => Users.id, { onDelete: "cascade" })
      .notNull(),
    organizationId: uuid("organization_id")
      .references(() => Organizations.id, { onDelete: "cascade" })
      .notNull(),
    happenedAt: timestamp("happened_at", { withTimezone: true }).defaultNow().notNull()
  },
  table => ({
    userIdActionHappenedAtIdx: index("template_rate_limit_events_user_id_action_happened_at_idx").on(table.userId, table.action, table.happenedAt),
    organizationIdActionHappenedAtIdx: index("template_rate_limit_events_organization_id_action_happened_at_idx").on(
      table.organizationId,
      table.action,
      table.happenedAt
    )
  })
);
