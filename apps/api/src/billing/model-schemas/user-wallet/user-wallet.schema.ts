import { isNull, sql } from "drizzle-orm";
import { type AnyPgColumn, boolean, check, numeric, pgTable, serial, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";

// eslint-disable-next-line import-x/no-cycle
import { Reservations } from "@src/billing/model-schemas/reservation/reservation.schema";
import { Organizations } from "@src/organization/model-schemas/organization/organization.schema";
import { Users } from "@src/user/model-schemas/user/user.schema";

export const UserWallets = pgTable(
  "user_wallets",
  {
    id: serial("id").primaryKey(),
    /** The personal wallet's owner; null on a team organization's wallet and once its owner is deleted, so the wallet row and its derivation index survive. */
    userId: uuid("user_id")
      .references(() => Users.id, { onDelete: "set null" })
      .unique(),
    organizationId: uuid("organization_id").references(() => Organizations.id),
    /** Set on a reservation's wallet, which sits beside its organization's on-demand wallet and only leases from the reserved provider. */
    reservationId: uuid("reservation_id")
      .references(() => Reservations.id)
      .unique(),
    createdByUserId: uuid("created_by_user_id").references(() => Users.id, { onDelete: "set null" }),
    address: varchar("address").unique(),
    deploymentAllowance: allowance("deployment_allowance"),
    feeAllowance: allowance("fee_allowance"),
    isTrialing: boolean("trial").default(true),
    /** Stays null on a wallet that never trialed and on one whose trial ended before this column existed, so null with `trial` false does not mean the trial is running. */
    trialEndedAt: timestamp("trial_ended_at", { withTimezone: true }),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    creditsLowNotifiedAt: timestamp("credits_low_notified_at", { withTimezone: true }),
    creditsSufficientSince: timestamp("credits_sufficient_since", { withTimezone: true }),
    creditsLowSince: timestamp("credits_low_since", { withTimezone: true }),
    /** Only meaningful while `credits_low_notified_at` is set: every new credits-low email clears it, so each low episode warns of closure once. */
    creditsExhaustedNotifiedAt: timestamp("credits_exhausted_notified_at", { withTimezone: true }),
    /** Set when a wallet is wiped for workload abuse; a locked wallet is skipped by fee refills and probes but may still convert by paying. */
    abuseLockedAt: timestamp("abuse_locked_at", { withTimezone: true }),
    abuseLockedReason: varchar("abuse_locked_reason", { length: 64 }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull()
  },
  table => ({
    organizationIdUnique: uniqueIndex("user_wallets_organization_id_unique")
      .on(table.organizationId)
      .where(sql`${table.organizationId} IS NOT NULL AND ${table.reservationId} IS NULL`),
    /** Account deletion keeps the wallet row with neither owner nor organization, so only a wallet that still has an owner must have an organization. */
    organizationIdRequiredWhileOwned: check(
      "user_wallets_organization_id_required_while_owned",
      sql`${table.organizationId} IS NOT NULL OR ${table.userId} IS NULL`
    ),
    reservationWalletHasNoUser: check("user_wallets_reservation_wallet_has_no_user", sql`${table.reservationId} IS NULL OR ${table.userId} IS NULL`)
  })
);

/** The one rule that keeps a reservation's wallet out of anything meant for an organization's or a user's own wallet. */
export function isOnDemandWallet(table: { reservationId: AnyPgColumn }) {
  return isNull(table.reservationId);
}

function allowance(name: string) {
  return numeric(name, {
    precision: 20,
    scale: 2
  })
    .notNull()
    .default("0.00");
}
