import type { paths } from "@akashnetwork/console-api-types";

import { useServices } from "@src/context/ServicesProvider";
import { useFlag } from "@src/hooks/useFlag";

export type TeamReservation = paths["/v1/reservations"]["get"]["responses"][200]["content"]["application/json"]["data"][number];
export type TeamReservationInvoice = paths["/v1/reservations/invoices"]["get"]["responses"][200]["content"]["application/json"]["data"][number];

export const DEPENDENCIES = { useFlag };

/** The API answers 404 while the reservations flag is off, so the query waits for the same flag instead of asking. */
export function useTeamReservationsQuery(dependencies: typeof DEPENDENCIES = DEPENDENCIES) {
  const { api } = useServices();
  const isEnabled = dependencies.useFlag("reservations");

  return api.v1.listReservations.useQuery(undefined, { enabled: isEnabled, select: response => response.data });
}

export function useReservationInvoicesQuery(dependencies: typeof DEPENDENCIES = DEPENDENCIES) {
  const { api } = useServices();
  const isEnabled = dependencies.useFlag("reservations");

  return api.v1.listReservationInvoices.useQuery(undefined, { enabled: isEnabled, select: response => response.data });
}
