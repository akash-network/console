import { sql } from "drizzle-orm";
import { index, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { Organizations } from "@src/organization/model-schemas/organization/organization.schema";
import { Users } from "@src/user/model-schemas";

export const ALERT_ACTIVITY_TYPES = ["wallet_balance_alert", "deployment_closed_alert", "deployment_reclaim_alert"] as const;

export const activityTypeEnum = pgEnum("activity_type", [
  "deployment_close",
  "deployment_create",
  "deployment_update",
  "lease_create",
  ...ALERT_ACTIVITY_TYPES,
  "deployment_rename",
  "gpu_request_update",
  "template_update"
]);
export const activityStatusEnum = pgEnum("activity_status", ["pending", "succeeded", "failed", "info"]);
export const activityInitiatorEnum = pgEnum("activity_initiator", ["user", "system"]);

export type ActivityType = (typeof activityTypeEnum.enumValues)[number];
export type ActivityStatus = (typeof activityStatusEnum.enumValues)[number];
export type ActivityInitiator = (typeof activityInitiatorEnum.enumValues)[number];
export type AlertActivityType = (typeof ALERT_ACTIVITY_TYPES)[number];

export const SYSTEM_CLOSE_REASONS = ["runtime_limit_reached", "trial_ended", "provider_unreachable", "no_lease"] as const;

export type SystemCloseReason = (typeof SYSTEM_CLOSE_REASONS)[number];

export const DEPLOYMENT_SERVICE_SETTINGS = ["command", "args", "credentials", "expose", "storage"] as const;

export type DeploymentServiceSetting = (typeof DEPLOYMENT_SERVICE_SETTINGS)[number];

/** Names the variables a change touched and never their values, because any of them can be a secret. */
export type DeploymentServiceChanges = {
  service: string;
  image?: string;
  previousImage?: string;
  addedEnv?: string[];
  changedEnv?: string[];
  removedEnv?: string[];
  settings?: DeploymentServiceSetting[];
};

export type DeploymentChanges = {
  name?: { from: string | null; to: string };
  services?: DeploymentServiceChanges[];
};

export type ActivityMeta = {
  dseq?: string;
  providers?: string[];
  batchId?: string;
  manifestVersion?: string;
  txHash?: string;
  error?: { code: string; message: string };
  reason?: SystemCloseReason;
  alertId?: string;
  summary?: string;
  organizationId?: string;
  changes?: DeploymentChanges;
  hardwareRequestId?: string;
  hardwareRequestStatus?: string;
  templateId?: string;
};

export type NewActivity = {
  userId: string;
  type: ActivityType;
  status: ActivityStatus;
  initiator: ActivityInitiator;
  meta: ActivityMeta;
  dedupeKey: string | null;
};

/** `organizationId` is the organization of the wallet the action went through, whose feed lists it. */
export type FiledActivity = NewActivity & { organizationId: string | null };

export const ACTIVITIES_DEDUPE_KEY_INDEX = "activities_user_id_dedupe_key_idx";

export const Activities = pgTable(
  "activities",
  {
    id: uuid("id")
      .primaryKey()
      .notNull()
      .default(sql`uuid_generate_v4()`),
    userId: uuid("user_id")
      .references(() => Users.id, { onDelete: "cascade" })
      .notNull(),
    /** Null on activities recorded before they named one, which the personal organization's feed lists. */
    organizationId: uuid("organization_id").references(() => Organizations.id, { onDelete: "cascade" }),
    type: activityTypeEnum("type").notNull(),
    status: activityStatusEnum("status").notNull(),
    initiator: activityInitiatorEnum("initiator").notNull().default("user"),
    meta: jsonb("meta").$type<ActivityMeta>().notNull().default({}),
    /** Unique per user while set, so every writer reporting the same outcome lands on one row; a failed attempt clears it so a retry can open its own. */
    dedupeKey: text("dedupe_key"),
    seenAt: timestamp("seen_at", { withTimezone: true }),
    /** Millisecond precision so the page cursor, which round-trips through a JS Date, names a row exactly. */
    createdAt: timestamp("created_at", { withTimezone: true, precision: 3 }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull()
  },
  table => ({
    userIdCreatedAtIdIdx: index("activities_user_id_created_at_id_idx").on(table.userId, table.createdAt, table.id),
    createdAtIdx: index("activities_created_at_idx").on(table.createdAt),
    organizationIdIdx: index("activities_organization_id_idx")
      .on(table.organizationId)
      .where(sql`${table.organizationId} IS NOT NULL`),
    userIdUnseenIdx: index("activities_user_id_unseen_idx")
      .on(table.userId)
      .where(sql`${table.seenAt} IS NULL`),
    userIdDedupeKeyIdx: uniqueIndex(ACTIVITIES_DEDUPE_KEY_INDEX)
      .on(table.userId, table.dedupeKey)
      .where(sql`${table.dedupeKey} IS NOT NULL`),
    pendingTypeCreatedAtIdx: index("activities_pending_type_created_at_idx")
      .on(table.type, table.createdAt)
      .where(sql`${table.status} = 'pending'`)
  })
);
