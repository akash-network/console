import { bigint, pgEnum, pgTable, timestamp, uuid, varchar } from "drizzle-orm/pg-core";

import { Reservations } from "@src/billing/model-schemas/reservation/reservation.schema";

/** A pending funding may already be on chain, so the same invoice is never granted again until its outcome is known. */
export const reservationFundingStatusEnum = pgEnum("reservation_funding_status", ["pending", "landed"]);

export type ReservationFundingStatus = (typeof reservationFundingStatusEnum.enumValues)[number];

/**
 * One row per reservation invoice whose month was granted to the reservation's wallet. The grant comes from the funding wallet,
 * not from a payment, so it has no `stripe_transactions` row and never shows in the team's billing history.
 */
export const ReservationFundings = pgTable("reservation_fundings", {
  id: uuid("id").primaryKey().notNull().defaultRandom(),
  reservationId: uuid("reservation_id")
    .references(() => Reservations.id)
    .notNull(),
  /** The subscription invoice that billed the month; one funding per invoice keeps a retried request from granting twice. */
  stripeInvoiceId: varchar("stripe_invoice_id", { length: 255 }).notNull().unique(),
  address: varchar("address", { length: 255 }).notNull(),
  amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
  status: reservationFundingStatusEnum("status").notNull().default("pending"),
  txHash: varchar("tx_hash", { length: 64 }),
  /** The staff member who funded it, as admin names them. */
  fundedBy: varchar("funded_by", { length: 255 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull()
});
