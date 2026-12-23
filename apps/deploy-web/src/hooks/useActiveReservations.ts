import { isReservationActive } from "@src/components/reservations/reservedDeployments";
import { useActiveOrganization } from "@src/context/OrganizationProvider/OrganizationProvider";
import { useFlag } from "@src/hooks/useFlag";
import { useTickingNow } from "@src/hooks/useTickingNow";
import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import { useTeamReservationsQuery } from "@src/queries/useTeamReservationsQuery";

export const DEPENDENCIES = { useFlag, useActiveOrganization, useTeamReservationsQuery, useTickingNow };

/**
 * The active team's reservations running today; empty with the flag off, for a personal account, or while they load.
 * The clock ticks each minute, so a reservation that starts or ends while the page stays open shows up or drops off on its own.
 */
export function useActiveReservations({ dependencies: d = DEPENDENCIES }: { dependencies?: typeof DEPENDENCIES } = {}): TeamReservation[] {
  const isEnabled = d.useFlag("reservations");
  const { activeOrganization } = d.useActiveOrganization();
  const { data: reservations } = d.useTeamReservationsQuery();
  const isTeam = isEnabled && activeOrganization?.type === "team";
  const now = d.useTickingNow(isTeam);

  if (!isTeam || !reservations) return [];
  return reservations.filter(reservation => isReservationActive(reservation, new Date(now)));
}
