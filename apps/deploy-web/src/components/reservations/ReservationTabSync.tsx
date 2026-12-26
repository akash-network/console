import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { useServices } from "@src/context/ServicesProvider";
import { useTabReservationId } from "./useTabReservationId";

export const DEPENDENCIES = { useTabReservationId, useServices, useQueryClient };

/**
 * Names the tab's reservation on its API calls, so they act through the reservation's wallet. Everything read through the
 * other wallet is fetched again when it changes.
 */
export function ReservationTabSync({ dependencies: d = DEPENDENCIES }: { dependencies?: typeof DEPENDENCIES }) {
  const reservationId = d.useTabReservationId();
  const { tabReservation } = d.useServices();
  const queryClient = d.useQueryClient();

  useEffect(() => {
    if (tabReservation.reservationId === reservationId) return;

    tabReservation.show(reservationId);
    queryClient.invalidateQueries();
  }, [reservationId, tabReservation, queryClient]);

  return null;
}
