import { sql } from "drizzle-orm";
import { index, integer, pgEnum, pgTable, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core";

import { Apps, MAX_BRANCH_NAME_LENGTH } from "../app/app.schema";

export const appBuildTriggerEnum = pgEnum("app_build_trigger", ["import", "push", "manual", "rollback"]);

export type AppBuildTrigger = (typeof appBuildTriggerEnum.enumValues)[number];

export const appBuildStatusEnum = pgEnum("app_build_status", ["queued", "building", "deploying", "ready", "failed", "cancelled"]);

export type AppBuildStatus = (typeof appBuildStatusEnum.enumValues)[number];

export const AppBuilds = pgTable(
  "app_builds",
  {
    id: uuid("id")
      .primaryKey()
      .notNull()
      .default(sql`uuid_generate_v4()`),
    appId: uuid("app_id")
      .references(() => Apps.id, { onDelete: "cascade" })
      .notNull(),
    trigger: appBuildTriggerEnum("trigger").notNull(),
    status: appBuildStatusEnum("status").notNull().default("queued"),
    branch: varchar("branch", { length: MAX_BRANCH_NAME_LENGTH }).notNull(),
    commitSha: varchar("commit_sha", { length: 64 }).notNull(),
    commitMessage: text("commit_message"),
    commitAuthor: varchar("commit_author", { length: 255 }),
    /** Pinned to the digest the registry reports, never to what the build claims. Null until the build has pushed. */
    image: text("image"),
    /** What the runtime calls the lease the build runs in. Null for a rollback, which builds nothing. */
    buildRef: varchar("build_ref", { length: 100 }),
    /** SHA-256 of the token the build reports with, so a database read never yields a usable token. */
    reportTokenHash: varchar("report_token_hash", { length: 64 }),
    /** SHA-256 of the secret the build exchanges for registry tokens, kept like the report token's. */
    registrySecretHash: varchar("registry_secret_hash", { length: 64 }),
    logs: text("logs").notNull().default(""),
    /** Counts the bytes the build sent rather than the text stored, so a chunk the build sends twice is recognised whatever was stripped from it. */
    logsReceivedBytes: integer("logs_received_bytes").notNull().default(0),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull()
  },
  table => ({
    appIdCreatedAtIdx: index("app_builds_app_id_created_at_idx").on(table.appId, table.createdAt),
    /** Backs leaving a build lease's own activities out of the feeds, which looks one up by its dseq for every listed activity. */
    buildRefIdx: index("app_builds_build_ref_idx")
      .on(table.buildRef)
      .where(sql`${table.buildRef} IS NOT NULL`)
  })
);
