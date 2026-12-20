import type { paths } from "@akashnetwork/console-api-types";

import { canViewBillingAndUsage } from "@src/components/organizations/organizationAccess";
import { useActiveOrganization } from "@src/context/OrganizationProvider/OrganizationProvider";
import { useServices } from "@src/context/ServicesProvider";
import { useFlag } from "@src/hooks/useFlag";

export type TeamReservation = paths["/v1/reservations"]["get"]["responses"][200]["content"]["application/json"]["data"][number];
export type TeamReservationInvoice = paths["/v1/reservations/invoices"]["get"]["responses"][200]["content"]["application/json"]["data"][number];

export const DEPENDENCIES = { useFlag, useActiveOrganization };

/** The API answers 404 with the flag off and 403 to roles without billing access, so the queries ask only when neither applies. */
function useCanAskForReservations(dependencies: typeof DEPENDENCIES): boolean {
  const isFlagOn = dependencies.useFlag("reservations");
  const { activeOrganization } = dependencies.useActiveOrganization();
  return isFlagOn && !!activeOrganization && canViewBillingAndUsage(activeOrganization.role);
}

export function useTeamReservationsQuery(dependencies: typeof DEPENDENCIES = DEPENDENCIES) {
  const { api } = useServices();
  const canAsk = useCanAskForReservations(dependencies);
  const query = api.v1.listReservations.useQuery(undefined, { enabled: canAsk, select: response => response.data });

  return { ...query, data: canAsk ? query.data : undefined };
}

export function useReservationInvoicesQuery(dependencies: typeof DEPENDENCIES = DEPENDENCIES) {
  const { api } = useServices();
  const canAsk = useCanAskForReservations(dependencies);
  const query = api.v1.listReservationInvoices.useQuery(undefined, { enabled: canAsk, select: response => response.data });

  return { ...query, data: canAsk ? query.data : undefined };
}
