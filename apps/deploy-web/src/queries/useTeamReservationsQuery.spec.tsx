import { createProxy } from "@akashnetwork/react-query-proxy";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { useReservationInvoicesQuery, useTeamReservationsQuery } from "./useTeamReservationsQuery";

import { waitFor } from "@testing-library/react";
import { type RenderAppHookOptions, setupQuery } from "@tests/unit/query-client";

type ApiService = ReturnType<NonNullable<NonNullable<RenderAppHookOptions["services"]>["api"]>>;

describe("useTeamReservationsQuery", () => {
  it("unwraps the team's reservations and its invoices while the flag is on", async () => {
    const { result, listReservations, listReservationInvoices } = setup({
      isEnabled: true,
      useHook: () => ({ reservations: useTeamReservationsQuery(dependencies(true)), invoices: useReservationInvoicesQuery(dependencies(true)) })
    });

    await waitFor(() => expect(result.current.reservations.data).toEqual(["reservation"]));
    await waitFor(() => expect(result.current.invoices.data).toEqual(["invoice"]));
    expect(listReservations).toHaveBeenCalledOnce();
    expect(listReservationInvoices).toHaveBeenCalledOnce();
  });

  it("asks nothing while the flag is off: the API would answer 404", async () => {
    const { result, listReservations, listReservationInvoices } = setup({
      isEnabled: false,
      useHook: () => ({ reservations: useTeamReservationsQuery(dependencies(false)), invoices: useReservationInvoicesQuery(dependencies(false)) })
    });

    await new Promise(resolve => setTimeout(resolve, 20));
    expect(result.current.reservations.data).toBeUndefined();
    expect(listReservations).not.toHaveBeenCalled();
    expect(listReservationInvoices).not.toHaveBeenCalled();
  });

  function dependencies(isEnabled: boolean) {
    return { useFlag: () => isEnabled };
  }

  function setup<T>(input: { isEnabled: boolean; useHook: () => T }) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const listReservations = vi.fn().mockResolvedValue({ data: ["reservation"] });
    const listReservationInvoices = vi.fn().mockResolvedValue({ data: ["invoice"] });
    const api = createProxy({ v1: { listReservations, listReservationInvoices } }) as unknown as ApiService;

    const { result } = setupQuery(input.useHook, { services: { api: () => api, queryClient: () => queryClient } });

    return { result, listReservations, listReservationInvoices };
  }
});
