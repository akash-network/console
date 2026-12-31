import { relations, sql } from "drizzle-orm";
import { type AnyPgColumn, boolean, check, index, integer, pgEnum, pgTable, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core";

// eslint-disable-next-line import-x/no-cycle
import { UserWallets } from "@src/billing/model-schemas/user-wallet/user-wallet.schema";
// eslint-disable-next-line import-x/no-cycle
import { Organizations } from "@src/organization/model-schemas/organization/organization.schema";
// eslint-disable-next-line import-x/no-cycle
import { Templates } from "@src/user/model-schemas/template/template.schema";

export const userAgentMaxLength = 500;

export const accountStatusEnum = pgEnum("account_status", ["active", "suspended", "terminated"]);

export const Users = pgTable(
  "userSetting",
  {
    id: uuid("id")
      .primaryKey()
      .notNull()
      .default(sql`uuid_generate_v4()`),
    userId: varchar("userId", { length: 255 }).unique(),
    username: varchar("username", { length: 255 }).unique(),
    email: varchar("email", { length: 255 }),
    emailVerified: boolean("emailVerified").default(false).notNull(),
    stripeCustomerId: varchar("stripeCustomerId", { length: 255 }),
    bio: text("bio"),
    subscribedToNewsletter: boolean("subscribedToNewsletter").default(false).notNull(),
    youtubeUsername: varchar("youtubeUsername", { length: 255 }),
    twitterUsername: varchar("twitterUsername", { length: 255 }),
    githubUsername: varchar("githubUsername", { length: 255 }),
    lastActiveAt: timestamp("last_active_at").defaultNow(),
    lastIp: varchar("last_ip", { length: 255 }),
    lastUserAgent: varchar("last_user_agent", { length: userAgentMaxLength }),
    lastFingerprint: varchar("last_fingerprint", { length: 255 }),
    lastBrowserId: uuid("last_browser_id"),
    onboardingSkippedAt: timestamp("onboardingSkippedAt"),
    fairUsePolicyAcceptedAt: timestamp("fair_use_policy_accepted_at", { withTimezone: true }),
    productUpdatesUnsubscribedAt: timestamp("product_updates_unsubscribed_at", { withTimezone: true }),
    getStartedDismissedAt: timestamp("get_started_dismissed_at", { withTimezone: true }),
    agentSetupCopiedAt: timestamp("agent_setup_copied_at", { withTimezone: true }),
    githubStarPromptedAt: timestamp("github_star_prompted_at", { withTimezone: true }),
    whatsNewSeenReleaseIds: text("whats_new_seen_release_ids")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    timezone: varchar("timezone", { length: 64 }),
    /** Set once the user picks a timezone in their profile, after which sign-in detection leaves it alone. */
    timezonePickedAt: timestamp("timezone_picked_at", { withTimezone: true }),
    lastUsedOrganizationId: uuid("last_used_organization_id").references((): AnyPgColumn => Organizations.id, { onDelete: "set null" }),
    accountStatus: accountStatusEnum("account_status").default("active").notNull(),
    /** Set by staff in the admin app; null falls back to TEAM_ORGANIZATIONS_PER_USER_LIMIT. */
    teamOrganizationLimit: integer("team_organization_limit"),
    /** Applies to every organization this user created; null falls back to PROJECTS_PER_ORGANIZATION_LIMIT. */
    projectsPerOrganizationLimit: integer("projects_per_organization_limit"),
    /** Set when a free trial is refused and cleared once the user's own wallet is activated; records no reason. */
    trialUnavailableAt: timestamp("trial_unavailable_at", { withTimezone: true }),
    createdAt: timestamp("created_at").defaultNow()
  },
  table => ({
    lastFingerprintIdx: index("userSetting_last_fingerprint_idx").on(table.lastFingerprint),
    accountStatusIdx: index("userSetting_account_status_idx").on(table.accountStatus),
    teamOrganizationLimitPositive: check("userSetting_team_organization_limit_positive", sql`${table.teamOrganizationLimit} > 0`),
    projectsPerOrganizationLimitPositive: check("userSetting_projects_per_organization_limit_positive", sql`${table.projectsPerOrganizationLimit} > 0`)
  })
);

export const UsersRelations = relations(Users, ({ one, many }) => ({
  userWallets: one(UserWallets, {
    fields: [Users.id],
    references: [UserWallets.userId]
  }),
  templates: many(Templates)
}));
