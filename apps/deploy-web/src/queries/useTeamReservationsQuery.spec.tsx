import { createProxy } from "@akashnetwork/react-query-proxy";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { OrganizationRole } from "@src/types/organization";
import type { DEPENDENCIES } from "./useTeamReservationsQuery";
import { useReservationInvoicesQuery, useTeamReservationsQuery } from "./useTeamReservationsQuery";

import { waitFor } from "@testing-library/react";
import { type RenderAppHookOptions, setupQuery } from "@tests/unit/query-client";

type ApiService = ReturnType<NonNullable<NonNullable<RenderAppHookOptions["services"]>["api"]>>;

describe("useTeamReservationsQuery", () => {
  it("unwraps the team's reservations and its invoices while the flag is on", async () => {
    const { result, listReservations, listReservationInvoices } = setup({ isFlagOn: true, role: "owner" });

    await waitFor(() => expect(result.current.reservations.data).toEqual(["reservation"]));
    await waitFor(() => expect(result.current.invoices.data).toEqual(["invoice"]));
    expect(listReservations).toHaveBeenCalledOnce();
    expect(listReservationInvoices).toHaveBeenCalledOnce();
  });

  it("asks nothing while the flag is off: the API would answer 404", async () => {
    const { result, listReservations, listReservationInvoices } = setup({ isFlagOn: false, role: "owner" });

    await new Promise(resolve => setTimeout(resolve, 20));
    expect(result.current.reservations.data).toBeUndefined();
    expect(result.current.invoices.data).toBeUndefined();
    expect(listReservations).not.toHaveBeenCalled();
    expect(listReservationInvoices).not.toHaveBeenCalled();
  });

  it.each(["member", "viewer"] as const)("asks nothing for a %s, who has no billing access: the API would answer 403", async role => {
    const { listReservations, listReservationInvoices } = setup({ isFlagOn: true, role });

    await new Promise(resolve => setTimeout(resolve, 20));
    expect(listReservations).not.toHaveBeenCalled();
    expect(listReservationInvoices).not.toHaveBeenCalled();
  });

  it.each([
    { isFlagOn: true, role: "member", isDeniedToRole: true },
    { isFlagOn: true, role: "viewer", isDeniedToRole: true },
    { isFlagOn: true, role: "owner", isDeniedToRole: false },
    { isFlagOn: true, role: "billing", isDeniedToRole: false },
    { isFlagOn: false, role: "member", isDeniedToRole: false },
    { isFlagOn: true, role: undefined, isDeniedToRole: false }
  ] as const)("says the reservations are denied to the role only for a known role without billing access: $role, flag $isFlagOn", ({ isFlagOn, role, isDeniedToRole }) => {
    const { result } = setup({ isFlagOn, role });

    expect(result.current.reservations.isDeniedToRole).toBe(isDeniedToRole);
  });

  it("asks nothing without an active organization", async () => {
    const { listReservations } = setup({ isFlagOn: true, role: undefined });

    await new Promise(resolve => setTimeout(resolve, 20));
    expect(listReservations).not.toHaveBeenCalled();
  });

  it("drops the fetched reservations and invoices once the flag turns off", async () => {
    const state = { isFlagOn: true };
    const { result, rerender } = setup({ isFlagOn: () => state.isFlagOn, role: "owner" });
    await waitFor(() => expect(result.current.invoices.data).toEqual(["invoice"]));
    await waitFor(() => expect(result.current.reservations.data).toEqual(["reservation"]));

    state.isFlagOn = false;
    rerender();

    expect(result.current.reservations.data).toBeUndefined();
    expect(result.current.invoices.data).toBeUndefined();
  });

  function setup(input: { isFlagOn: boolean | (() => boolean); role: OrganizationRole | undefined }) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const listReservations = vi.fn().mockResolvedValue({ data: ["reservation"] });
    const listReservationInvoices = vi.fn().mockResolvedValue({ data: ["invoice"] });
    const api = createProxy({ v1: { listReservations, listReservationInvoices } }) as unknown as ApiService;
    const dependencies: typeof DEPENDENCIES = {
      useFlag: () => (typeof input.isFlagOn === "function" ? input.isFlagOn() : input.isFlagOn),
      useActiveOrganization: () =>
        mock<ReturnType<typeof DEPENDENCIES.useActiveOrganization>>({ activeOrganization: input.role ? mock({ role: input.role }) : undefined })
    };

    const { result, rerender } = setupQuery(
      () => ({ reservations: useTeamReservationsQuery(dependencies), invoices: useReservationInvoicesQuery(dependencies) }),
      { services: { api: () => api, queryClient: () => queryClient } }
    );

    return { result, rerender, listReservations, listReservationInvoices };
  }
});
