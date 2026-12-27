import type { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { AppDIContainer } from "@src/context/ServicesProvider/ServicesProvider";
import { TabReservation } from "@src/services/tab-reservation/tab-reservation";
import { type DEPENDENCIES, ReservationTabSync } from "./ReservationTabSync";

import { render } from "@testing-library/react";

describe(ReservationTabSync.name, () => {
  it("names the tab's reservation on its API calls and fetches again what the other wallet answered", () => {
    const { tabReservation, invalidateQueries } = setup({ reservationId: "r1" });

    expect(tabReservation.reservationId).toBe("r1");
    expect(invalidateQueries).toHaveBeenCalledTimes(1);
  });

  it("names none and fetches nothing again while the tab deploys on no reservation", () => {
    const { tabReservation, invalidateQueries } = setup({ reservationId: undefined });

    expect(tabReservation.reservationId).toBeUndefined();
    expect(invalidateQueries).not.toHaveBeenCalled();
  });

  it("stops naming the reservation once the tab leaves it", () => {
    const { tabReservation, invalidateQueries, rerenderWith } = setup({ reservationId: "r1" });

    rerenderWith(undefined);

    expect(tabReservation.reservationId).toBeUndefined();
    expect(invalidateQueries).toHaveBeenCalledTimes(2);
  });

  function setup(input: { reservationId: string | undefined }) {
    const tabReservation = new TabReservation();
    const invalidateQueries = vi.fn();
    let reservationId = input.reservationId;
    const dependencies: typeof DEPENDENCIES = {
      useTabReservationId: () => reservationId,
      useServices: () => ({ tabReservation }) as unknown as AppDIContainer,
      useQueryClient: () => mock<QueryClient>({ invalidateQueries })
    };
    const view = render(<ReservationTabSync dependencies={dependencies} />);

    return {
      tabReservation,
      invalidateQueries,
      rerenderWith: (next: string | undefined) => {
        reservationId = next;
        view.rerender(<ReservationTabSync dependencies={dependencies} />);
      }
    };
  }
});
