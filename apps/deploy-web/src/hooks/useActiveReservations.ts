import { hasEnded, useNow } from "@src/components/reservations/reservationFormat";
import { useActiveOrganization } from "@src/context/OrganizationProvider/OrganizationProvider";
import { useFlag } from "@src/hooks/useFlag";
import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import { useTeamReservationsQuery } from "@src/queries/useTeamReservationsQuery";

export const DEPENDENCIES = { useFlag, useActiveOrganization, useTeamReservationsQuery, useNow };

export function isReservationActive(reservation: Pick<TeamReservation, "startsAt" | "endsAt">, now: Date): boolean {
  return new Date(reservation.startsAt).getTime() <= now.getTime() && !hasEnded(reservation.endsAt, now);
}

/** The active team's reservations running today; empty with the flag off, for a personal account, or while they load. */
export function useActiveReservations({ dependencies: d = DEPENDENCIES }: { dependencies?: typeof DEPENDENCIES } = {}): TeamReservation[] {
  const isEnabled = d.useFlag("reservations");
  const { activeOrganization } = d.useActiveOrganization();
  const { data: reservations } = d.useTeamReservationsQuery();
  const now = d.useNow();

  if (!isEnabled || activeOrganization?.type !== "team" || !reservations) return [];
  return reservations.filter(reservation => isReservationActive(reservation, now));
}
