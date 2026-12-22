import { useFlag } from "@src/hooks/useFlag";
import { useDeploymentsListQuery } from "@src/queries/useDeploymentsListQuery";
import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import { useTeamReservationsQuery } from "@src/queries/useTeamReservationsQuery";
import type { LeaseDto } from "@src/types/deployment";
import { useNow } from "./reservationFormat";
import type { ReservedDeployment } from "./reservedDeployments";
import { allocateReservations, isReservationActive } from "./reservedDeployments";

export const DEPENDENCIES = { useFlag, useTeamReservationsQuery, useNow, useDeploymentsListQuery };

/** The most the deployments list returns in one page. A team past it shares the reservation among its newest active deployments only. */
const ACTIVE_DEPLOYMENTS_LIMIT = 100;

export function useActiveReservations(dependencies: typeof DEPENDENCIES = DEPENDENCIES): TeamReservation[] {
  const isEnabled = dependencies.useFlag("reservations");
  const { data: reservations } = dependencies.useTeamReservationsQuery();
  const now = dependencies.useNow();

  if (!isEnabled || !reservations) return [];
  return reservations.filter(reservation => isReservationActive(reservation, now));
}

/** A deployment is on a reservation only once the team's other active deployments have loaded and left room for its GPUs. */
export function useDeploymentReservation(
  dseq: string,
  leases: LeaseDto[] | null | undefined,
  dependencies: typeof DEPENDENCIES = DEPENDENCIES
): ReservedDeployment | undefined {
  const reservations = useActiveReservations(dependencies);
  const { data: activeDeployments } = dependencies.useDeploymentsListQuery(
    { state: "active", search: "", skip: 0, limit: ACTIVE_DEPLOYMENTS_LIMIT },
    { enabled: reservations.length > 0 }
  );

  if (!reservations.length || !activeDeployments) return undefined;

  const others = activeDeployments.deployments
    .filter(deployment => deployment.dseq !== dseq)
    .map(deployment => ({ dseq: deployment.dseq, leases: deployment.leases ?? [] }));
  return allocateReservations(reservations, [...others, { dseq, leases: leases ?? [] }]).get(dseq);
}
