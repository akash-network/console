import { integer, jsonb, pgTable, serial, timestamp, unique, uuid, varchar } from "drizzle-orm/pg-core";

import { Reservations } from "@src/billing/model-schemas/reservation/reservation.schema";

/** Append-only: every saved version of a reservation stays, so what was agreed at any point can be read back. */
export const ReservationVersions = pgTable(
  "reservation_versions",
  {
    id: serial("id").primaryKey(),
    reservationId: uuid("reservation_id")
      .references(() => Reservations.id)
      .notNull(),
    version: integer("version").notNull(),
    snapshot: jsonb("snapshot").$type<Record<string, unknown>>().notNull(),
    savedBy: varchar("saved_by", { length: 255 }).notNull(),
    savedAt: timestamp("saved_at", { withTimezone: true }).defaultNow().notNull()
  },
  table => [unique("reservation_versions_reservation_id_version_unique").on(table.reservationId, table.version)]
);
