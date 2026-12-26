import { useSearchParams } from "next/navigation";

import { useActiveReservations } from "@src/hooks/useActiveReservations";
import { requestedReservationIdOf } from "./ReservationDeployContext";

export const DEPENDENCIES = { useActiveReservations, useSearchParams };

/**
 * The reservation this tab deploys on: the one its URL names, once it is one of the team's reservations running today. With
 * the reservations flag off, for a personal account or while the team's reservations load, there is none.
 */
export function useTabReservationId(dependencies: typeof DEPENDENCIES = DEPENDENCIES): string | undefined {
  const requestedId = requestedReservationIdOf(dependencies.useSearchParams());
  const reservations = dependencies.useActiveReservations();

  return requestedId && reservations.some(reservation => reservation.id === requestedId) ? requestedId : undefined;
}
