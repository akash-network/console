import type { PropsWithChildren, ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { OrganizationOutput, OrganizationRole } from "@src/types/organization";
import type { HardwareRequest } from "../gpuRequestStatus/gpuRequestStatus";
import { DEPENDENCIES, GpuRequestsPage } from "./GpuRequestsPage";

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { buildHardwareRequest } from "@tests/seeders/hardwareRequest";
import { MockComponents } from "@tests/unit/mocks";

describe(GpuRequestsPage.name, () => {
  it("lists the organization's requests, newest first", () => {
    const older = buildHardwareRequest({ createdAt: "2026-10-01T00:00:00.000Z" });
    const newer = buildHardwareRequest({ createdAt: "2026-11-01T00:00:00.000Z" });
    const { GpuRequestCard, SettingsLayout } = setup({ requests: [older, newer] });

    expect(GpuRequestCard.mock.calls.map(([props]) => props.request)).toEqual([newer, older]);
    expect(SettingsLayout).toHaveBeenCalledWith(
      expect.objectContaining({ title: "GPU requests", description: "Hardware your organization asked us to source, and where each request stands." }),
      expect.anything()
    );
  });

  it("opens a new request from the header", async () => {
    const { GpuQuoteRequestFlow } = setup({ requests: [buildHardwareRequest()] });

    await userEvent.click(screen.getByRole("button", { name: "New request" }));

    expect(GpuQuoteRequestFlow).toHaveBeenLastCalledWith(expect.objectContaining({ source: "requests_page" }), expect.anything());
    act(() => GpuQuoteRequestFlow.mock.lastCall![0].onClose());
    expect(screen.queryByText("GPU quote request")).not.toBeInTheDocument();
  });

  it("offers a new request when there are none yet", async () => {
    const { GpuQuoteRequestFlow, GpuRequestCard } = setup({ requests: [] });

    expect(screen.getByRole("heading", { name: "No GPU requests yet" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "New request" })).toHaveLength(1);
    expect(GpuRequestCard).not.toHaveBeenCalled();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "New request" }));

    expect(screen.getByText("GPU quote request")).toBeInTheDocument();
    expect(GpuQuoteRequestFlow).toHaveBeenCalled();
  });

  it("lets the viewer withdraw only the requests they may", async () => {
    const own = buildHardwareRequest({ userId: "me", createdAt: "2026-11-02T00:00:00.000Z" });
    const teammates = buildHardwareRequest({ userId: "teammate", createdAt: "2026-11-01T00:00:00.000Z" });
    const { GpuRequestCard, WithdrawGpuRequestDialog } = setup({ requests: [own, teammates], role: "member" });

    const [ownCard, teammatesCard] = GpuRequestCard.mock.calls.map(([props]) => props);
    expect(teammatesCard.onWithdraw).toBeUndefined();
    act(() => ownCard.onWithdraw!());

    expect(WithdrawGpuRequestDialog).toHaveBeenLastCalledWith(expect.objectContaining({ request: own }), expect.anything());
    act(() => WithdrawGpuRequestDialog.mock.lastCall![0].onClose());
    expect(screen.queryByText("Withdraw dialog")).not.toBeInTheDocument();
  });

  it("lets an admin withdraw a teammate's request", () => {
    const { GpuRequestCard } = setup({ requests: [buildHardwareRequest({ userId: "teammate" })], role: "admin" });

    expect(GpuRequestCard.mock.lastCall![0].onWithdraw).toBeInstanceOf(Function);
  });

  it("offers no withdrawal before the user and organization load", () => {
    const { GpuRequestCard } = setup({ requests: [buildHardwareRequest({ userId: null })], isSignedOut: true });

    expect(GpuRequestCard.mock.lastCall![0].onWithdraw).toBeUndefined();
  });

  it("shows the offers of requests that have reached them", () => {
    const withOffers = buildHardwareRequest({ status: "offers", createdAt: "2026-11-02T00:00:00.000Z" });
    const sourcing = buildHardwareRequest({ status: "sourcing", createdAt: "2026-11-01T00:00:00.000Z" });
    const { GpuRequestCard } = setup({ requests: [withOffers, sourcing] });

    const [withOffersCard, sourcingCard] = GpuRequestCard.mock.calls.map(([props]) => props);
    expect(withOffersCard.offers).toMatchObject({ props: { request: withOffers, viewer: { userId: "me", role: "member" } } });
    expect(sourcingCard.offers).toBe(false);
  });

  it("focuses the request a link pointed at", () => {
    const linked = buildHardwareRequest({ id: "linked", createdAt: "2026-11-02T00:00:00.000Z" });
    const other = buildHardwareRequest({ createdAt: "2026-11-01T00:00:00.000Z" });
    const { GpuRequestCard } = setup({ requests: [linked, other], requestId: "linked" });

    expect(GpuRequestCard.mock.calls.map(([props]) => props.isFocused)).toEqual([true, false]);
  });

  it("shows that the requests are loading", () => {
    setup({ isLoading: true });

    expect(screen.getByText("Loading your requests…")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "No GPU requests yet" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New request" })).not.toBeInTheDocument();
  });

  it("says when the requests could not be loaded", () => {
    setup({ isError: true });

    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load your requests. Try again in a moment.");
    expect(screen.queryByText("Loading your requests…")).not.toBeInTheDocument();
  });

  it("shows the alerts below the requests when gpu availability alerts are on", () => {
    const { GpuAlertsSection, GpuRequestCard } = setup({ requests: [buildHardwareRequest()], isAlertsEnabled: true });

    expect(GpuRequestCard).toHaveBeenCalled();
    expect(GpuAlertsSection).toHaveBeenCalled();
  });

  it("leaves the alerts out when gpu availability alerts are off", () => {
    const { GpuAlertsSection } = setup({ requests: [] });

    expect(GpuAlertsSection).not.toHaveBeenCalled();
  });

  it("opens the request form from a reservation, starting from its model, count and term", async () => {
    const { GpuQuoteRequestFlow } = setup({ capacityForReservationId: "reservation-1", reservations: [RESERVATION] });

    expect(screen.getByText("GPU quote request")).toBeInTheDocument();
    expect(GpuQuoteRequestFlow.mock.lastCall?.[0]).toMatchObject({
      source: "reserve_capacity",
      initialAnswers: { gpuModel: "h100", gpuCount: 16 },
      initialTerm: "12_months",
      note: "Starts from your reservation of 16× H100 until Dec 31, 2027."
    });

    act(() => GpuQuoteRequestFlow.mock.lastCall?.[0].onClose());

    expect(screen.queryByText("GPU quote request")).not.toBeInTheDocument();
  });

  it("opens no request form for a reservation the team doesn't have, none asked for, one that ended, or with the reservations flag off", () => {
    setup({ capacityForReservationId: "unknown", reservations: [RESERVATION] });
    setup({ reservations: [RESERVATION] });
    setup({ capacityForReservationId: "reservation-1", reservations: [RESERVATION], isReservationsEnabled: false });
    setup({ capacityForReservationId: "reservation-1", reservations: [{ ...RESERVATION, endsAt: "2026-12-17T00:00:00.000Z" }] });

    expect(screen.queryByText("GPU quote request")).not.toBeInTheDocument();
  });

  it("opens one request at a time when New request is clicked before the reservation to extend loads", async () => {
    const { GpuQuoteRequestFlow, loadReservations } = setup({
      capacityForReservationId: "reservation-1",
      reservations: undefined,
      requests: [buildHardwareRequest()]
    });

    await userEvent.click(screen.getByRole("button", { name: "New request" }));
    loadReservations([RESERVATION]);

    expect(screen.getAllByText("GPU quote request")).toHaveLength(1);
    expect(GpuQuoteRequestFlow).not.toHaveBeenCalledWith(expect.objectContaining({ source: "reserve_capacity" }), expect.anything());
  });

  function setup(input: {
    capacityForReservationId?: string;
    reservations?: TeamReservation[];
    isReservationsEnabled?: boolean;
    isAlertsEnabled?: boolean;
    requests?: HardwareRequest[];
    isLoading?: boolean;
    isError?: boolean;
    role?: OrganizationRole;
    requestId?: string;
    isSignedOut?: boolean;
  }) {
    const loaded = { reservations: input.reservations };
    const GpuRequestCard = vi.fn<typeof DEPENDENCIES.GpuRequestCard>(() => null);
    const WithdrawGpuRequestDialog = vi.fn<typeof DEPENDENCIES.WithdrawGpuRequestDialog>(() => <div>Withdraw dialog</div>);
    const GpuQuoteRequestFlow = vi.fn<typeof DEPENDENCIES.GpuQuoteRequestFlow>(() => <div>GPU quote request</div>);
    const GpuAlertsSection = vi.fn<typeof DEPENDENCIES.GpuAlertsSection>(() => null);
    const SettingsLayout = vi.fn(({ headerActions, children }: PropsWithChildren<{ headerActions?: ReactNode }>) => (
      <div>
        {headerActions}
        {children}
      </div>
    ));
    const dependencies = MockComponents(DEPENDENCIES, {
      Layout: (({ children }: PropsWithChildren) => <div>{children}</div>) as never,
      SettingsLayout: SettingsLayout as never,
      GpuRequestCard,
      GpuQuoteRequestFlow,
      WithdrawGpuRequestDialog,
      GpuAlertsSection,
      useFlag: flag => (flag === "gpu_availability_alerts" ? !!input.isAlertsEnabled : flag === "reservations" && (input.isReservationsEnabled ?? true)),
      useTeamReservationsQuery: () => mock<ReturnType<typeof DEPENDENCIES.useTeamReservationsQuery>>({ data: loaded.reservations }),
      useNow: () => new Date("2026-12-18T12:00:00.000Z"),
      useUser: () => mock<ReturnType<typeof DEPENDENCIES.useUser>>({ user: input.isSignedOut ? undefined : { id: "me" } }),
      useActiveOrganization: () =>
        mock<ReturnType<typeof DEPENDENCIES.useActiveOrganization>>({
          activeOrganization: input.isSignedOut ? undefined : mock<OrganizationOutput>({ role: input.role ?? "member" })
        }),
      useHardwareRequestsQuery: () =>
        Object.assign(mock<ReturnType<typeof DEPENDENCIES.useHardwareRequestsQuery>>(), {
          data: input.requests,
          isLoading: input.isLoading ?? false,
          isError: input.isError ?? false
        })
    });

    const page = () => <GpuRequestsPage requestId={input.requestId} capacityForReservationId={input.capacityForReservationId} dependencies={dependencies} />;
    const { rerender } = render(page());
    const loadReservations = (reservations: TeamReservation[]) => {
      loaded.reservations = reservations;
      rerender(page());
    };

    return { GpuAlertsSection, GpuRequestCard, GpuQuoteRequestFlow, SettingsLayout, WithdrawGpuRequestDialog, loadReservations };
  }
});

const RESERVATION: TeamReservation = {
  id: "reservation-1",
  providerAddress: "akash1provider",
  gpuModel: "H100",
  gpuCount: 16,
  startsAt: "2026-01-01T00:00:00.000Z",
  endsAt: "2027-12-31T00:00:00.000Z",
  monthlyFeeCents: 1_000_000
};
