import { sql } from "drizzle-orm";
import { bigint, check, date, integer, pgTable, timestamp, uuid, varchar } from "drizzle-orm/pg-core";

// eslint-disable-next-line import-x/no-cycle
import { Organizations } from "@src/organization/model-schemas/organization/organization.schema";

/** A team's prepaid term of GPUs on one provider; staff record it outside Console, which only reads it to keep the reservation's wallet on that provider. */
export const Reservations = pgTable(
  "reservations",
  {
    id: uuid("id").primaryKey().notNull().defaultRandom(),
    organizationId: uuid("organization_id")
      .references(() => Organizations.id)
      .notNull(),
    providerAddress: varchar("provider_address").notNull(),
    gpuModel: varchar("gpu_model").notNull(),
    gpuCount: integer("gpu_count").notNull(),
    startsAt: date("starts_at").notNull(),
    endsAt: date("ends_at").notNull(),
    monthlyFeeCents: bigint("monthly_fee_cents", { mode: "number" }).notNull(),
    stripeSubscriptionId: varchar("stripe_subscription_id"),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull()
  },
  table => [
    check("reservations_gpu_count_positive", sql`${table.gpuCount} > 0`),
    check("reservations_ends_after_start", sql`${table.endsAt} > ${table.startsAt}`),
    check("reservations_monthly_fee_not_negative", sql`${table.monthlyFeeCents} >= 0`)
  ]
);
