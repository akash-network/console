import type { paths } from "@akashnetwork/console-api-types";

import { canViewBillingAndUsage } from "@src/components/organizations/organizationAccess";
import { useActiveOrganization } from "@src/context/OrganizationProvider/OrganizationProvider";
import { useServices } from "@src/context/ServicesProvider";
import { useFlag } from "@src/hooks/useFlag";

export type TeamReservation = paths["/v1/reservations"]["get"]["responses"][200]["content"]["application/json"]["data"][number];
export type TeamReservationInvoice = paths["/v1/reservations/invoices"]["get"]["responses"][200]["content"]["application/json"]["data"][number];

export const DEPENDENCIES = { useFlag, useActiveOrganization };

/** The API answers 404 with the flag off and 403 to roles without billing access, so the queries ask only when neither applies. */
function useReservationsAccess(dependencies: typeof DEPENDENCIES): { canAsk: boolean; isDeniedToRole: boolean } {
  const isFlagOn = dependencies.useFlag("reservations");
  const { activeOrganization } = dependencies.useActiveOrganization();
  const hasBillingAccess = !!activeOrganization && canViewBillingAndUsage(activeOrganization.role);
  return { canAsk: isFlagOn && hasBillingAccess, isDeniedToRole: isFlagOn && !!activeOrganization && !hasBillingAccess };
}

export function useTeamReservationsQuery(dependencies: typeof DEPENDENCIES = DEPENDENCIES) {
  const { api } = useServices();
  const { canAsk, isDeniedToRole } = useReservationsAccess(dependencies);
  const query = api.v1.listReservations.useQuery(undefined, { enabled: canAsk, select: response => response.data });

  return { ...query, data: canAsk ? query.data : undefined, isDeniedToRole };
}

export function useReservationInvoicesQuery(dependencies: typeof DEPENDENCIES = DEPENDENCIES) {
  const { api } = useServices();
  const { canAsk } = useReservationsAccess(dependencies);
  const query = api.v1.listReservationInvoices.useQuery(undefined, { enabled: canAsk, select: response => response.data });

  return { ...query, data: canAsk ? query.data : undefined };
}
