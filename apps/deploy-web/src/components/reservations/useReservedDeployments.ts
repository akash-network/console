import { useFlag } from "@src/hooks/useFlag";
import { useDeploymentsListQuery } from "@src/queries/useDeploymentsListQuery";
import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import { useTeamReservationsQuery } from "@src/queries/useTeamReservationsQuery";
import type { LeaseDto } from "@src/types/deployment";
import { useNow } from "./reservationFormat";
import type { AllocatedDeployment, ReservedDeployment } from "./reservedDeployments";
import { allocateReservations, hasUnrecordedReservedGpus, isReservationActive } from "./reservedDeployments";

export const DEPENDENCIES = { useFlag, useTeamReservationsQuery, useNow, useDeploymentsListQuery };

/** The most the deployments list returns in one page. Past it, which deployments the reservation covers can't be told, so none is shown as covered. */
const ACTIVE_DEPLOYMENTS_LIMIT = 100;

export function useActiveReservations(dependencies: typeof DEPENDENCIES = DEPENDENCIES): TeamReservation[] {
  const isEnabled = dependencies.useFlag("reservations");
  const { data: reservations } = dependencies.useTeamReservationsQuery();
  const now = dependencies.useNow();

  if (!isEnabled || !reservations) return [];
  return reservations.filter(reservation => isReservationActive(reservation, now));
}

/** The team's active deployments, whatever page or search the screen shows; undefined until they load, or when there are more than one page holds. */
function useTeamActiveDeployments(dependencies: typeof DEPENDENCIES): { reservations: TeamReservation[]; deployments: AllocatedDeployment[] | undefined } {
  const reservations = useActiveReservations(dependencies);
  const { data: activeDeployments } = dependencies.useDeploymentsListQuery(
    { state: "active", search: "", skip: 0, limit: ACTIVE_DEPLOYMENTS_LIMIT },
    { enabled: reservations.length > 0 }
  );
  if (
    !activeDeployments ||
    activeDeployments.isSearchTooBroad ||
    activeDeployments.hasNextPage ||
    (activeDeployments.total ?? 0) > activeDeployments.deployments.length
  )
    return { reservations, deployments: undefined };

  const deployments = activeDeployments.deployments.map(deployment => ({ dseq: deployment.dseq, leases: deployment.leases ?? [] }));
  return { reservations, deployments };
}

/** How the team's active deployments share its reservations; undefined until they load, or while a reserved provider's GPUs aren't all recorded. */
export function useReservationAllocation(dependencies: typeof DEPENDENCIES = DEPENDENCIES): Map<string, ReservedDeployment> | undefined {
  const { reservations, deployments } = useTeamActiveDeployments(dependencies);
  if (!reservations.length || !deployments || hasUnrecordedReservedGpus(reservations, deployments)) return undefined;
  return allocateReservations(reservations, deployments);
}

/** A deployment is on a reservation only once the team's other active deployments have loaded and left room for its GPUs. */
export function useDeploymentReservation(
  dseq: string,
  leases: LeaseDto[] | null | undefined,
  dependencies: typeof DEPENDENCIES = DEPENDENCIES
): ReservedDeployment | undefined {
  const { reservations, deployments } = useTeamActiveDeployments(dependencies);
  if (!reservations.length || !deployments) return undefined;

  const all = [...deployments.filter(deployment => deployment.dseq !== dseq), { dseq, leases: leases ?? [] }];
  if (hasUnrecordedReservedGpus(reservations, all)) return undefined;
  return allocateReservations(reservations, all).get(dseq);
}
