import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgTable, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";

import { UserWallets } from "@src/billing/model-schemas/user-wallet/user-wallet.schema";
import { Organizations } from "@src/organization/model-schemas/organization/organization.schema";
import { Users } from "@src/user/model-schemas/user/user.schema";

/** `lease_lost` moves a deployment its provider dropped, `provider_offline` one whose provider stopped answering, `requested` one its owner asked to move. */
export type FailoverReason = "lease_lost" | "provider_offline" | "requested";

export type FailoverStatus = "moving" | "moved" | "cancelled" | "failed";

export type FailoverOutcome = "provider_back" | "leased_elsewhere" | "turned_off" | "deployment_closed" | "no_provider" | "too_many_moves" | "stores_data";

/** `host_unknown`: the app never came up under a host Console recognizes; every other reason is why the record was left as it was. */
export type DnsChangeReason = "host_unknown" | "turned_off" | "not_connected" | "domain_not_connected" | "no_record" | "points_elsewhere" | "cloudflare_failed";

/** One of the deployment's own domains after a move; `manual` leaves pointing it at `toHost` to its owner. */
export type DnsChange = { domain: string; service: string; toHost: string | null; state: "pending" | "updated" | "manual"; reason?: DnsChangeReason };

export type FailoverPrice = { denom: string; amount: string };

/** One attempt at moving one placement of a deployment to another provider, kept as the deployment's failover history. */
export const DeploymentFailovers = pgTable(
  "deployment_failovers",
  {
    id: uuid("id")
      .primaryKey()
      .notNull()
      .default(sql`uuid_generate_v4()`),
    walletId: integer("wallet_id")
      .references(() => UserWallets.id, { onDelete: "cascade" })
      .notNull(),
    organizationId: uuid("organization_id")
      .references(() => Organizations.id, { onDelete: "cascade" })
      .notNull(),
    /** The member the deployment is filed under, whose definition the new provider is sent. */
    userId: uuid("user_id").references(() => Users.id, { onDelete: "set null" }),
    owner: varchar("owner", { length: 255 }).notNull(),
    dseq: varchar("dseq", { length: 255 }).notNull(),
    gseq: integer("gseq").notNull(),
    reason: varchar("reason", { length: 32 }).$type<FailoverReason>().notNull(),
    status: varchar("status", { length: 16 }).$type<FailoverStatus>().notNull().default("moving"),
    outcome: varchar("outcome", { length: 32 }).$type<FailoverOutcome>(),
    fromProvider: varchar("from_provider", { length: 255 }).notNull(),
    fromOseq: integer("from_oseq").notNull(),
    fromPrice: jsonb("from_price").$type<FailoverPrice>().notNull(),
    toProvider: varchar("to_provider", { length: 255 }),
    toOseq: integer("to_oseq"),
    toPrice: jsonb("to_price").$type<FailoverPrice>(),
    /** When Console chose the new provider, which bounds how long that provider may take to accept the app. */
    chosenAt: timestamp("chosen_at", { withTimezone: true }),
    /** When the deployment last went up for bids. */
    bidsRequestedAt: timestamp("bids_requested_at", { withTimezone: true }),
    excludedProviders: jsonb("excluded_providers").$type<string[]>().notNull().default([]),
    /** Null until the deployment has moved and its domains were first looked at. */
    dnsChanges: jsonb("dns_changes").$type<DnsChange[]>(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true })
  },
  table => ({
    onePerPlacementAtATime: uniqueIndex("deployment_failovers_moving_owner_dseq_gseq_idx")
      .on(table.owner, table.dseq, table.gseq)
      .where(sql`${table.status} = 'moving'`),
    ownerDseqCreatedAtIdx: index("deployment_failovers_owner_dseq_created_at_idx").on(table.owner, table.dseq, table.createdAt.desc())
  })
);
