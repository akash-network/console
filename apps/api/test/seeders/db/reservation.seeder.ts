import { container } from "tsyringe";

import type { ApiPgDatabase, ApiPgTables } from "@src/core";
import { POSTGRES_DB, resolveTable } from "@src/core";
import { createAkashAddress } from "../akash-address.seeder";

type ReservationInsert = ApiPgTables["Reservations"]["$inferInsert"];

export async function seedReservation(overrides: Partial<ReservationInsert> & Pick<ReservationInsert, "organizationId">) {
  const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
  const [reservation] = await db
    .insert(resolveTable("Reservations"))
    .values({
      providerAddress: createAkashAddress(),
      gpuModel: "gpu-model",
      gpuCount: 8,
      startsAt: "2030-01-01",
      endsAt: "2030-12-31",
      monthlyFeeCents: 100,
      ...overrides
    })
    .returning();

  return reservation;
}
