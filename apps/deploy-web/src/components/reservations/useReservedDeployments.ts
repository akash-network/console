import { useFlag } from "@src/hooks/useFlag";
import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import { useTeamReservationsQuery } from "@src/queries/useTeamReservationsQuery";
import type { LeaseDto } from "@src/types/deployment";
import { useNow } from "./reservationFormat";
import { isReservationActive, reservationOfDeployment } from "./reservedDeployments";

export const DEPENDENCIES = { useFlag, useTeamReservationsQuery, useNow };

export function useActiveReservations(dependencies: typeof DEPENDENCIES = DEPENDENCIES): TeamReservation[] {
  const isEnabled = dependencies.useFlag("reservations");
  const { data: reservations } = dependencies.useTeamReservationsQuery();
  const now = dependencies.useNow();

  if (!isEnabled || !reservations) return [];
  return reservations.filter(reservation => isReservationActive(reservation, now));
}

export function useDeploymentReservation(leases: LeaseDto[] | null | undefined, dependencies: typeof DEPENDENCIES = DEPENDENCIES): TeamReservation | undefined {
  const reservations = useActiveReservations(dependencies);
  const now = dependencies.useNow();
  return reservationOfDeployment(reservations, leases ?? [], now);
}
