import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { OrganizationRole } from "@src/types/organization";
import type { DEPENDENCIES } from "./ReservationPage";
import { ReservationPage } from "./ReservationPage";

import { render, screen, within } from "@testing-library/react";

describe(ReservationPage.name, () => {
  it("shows what is reserved, the monthly fee, the term and the time left, with no credit balance", () => {
    setup({ reservations: [RESERVATION] });

    expect(stat("Reserved")).toBe("16 GPUs");
    expect(stat("Monthly fee")).toBe("$24,300");
    expect(stat("Term")).toBe("Jan 1, 2027 – Dec 31, 2027");
    expect(stat("Time left")).toBe("12 months");
    expect(screen.getByRole("heading", { name: "16× H100" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "akash1provider" })).toHaveAttribute("href", expect.stringContaining("/providers/akash1provider"));
    expect(screen.getByText("16 H100 GPUs held for Acme Corp until Dec 31, 2027. Each month is invoiced to the team.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "New deployment" })).toHaveAttribute("href", "/new-deployment?reservation=reservation-1");
    expect(screen.getByRole("link", { name: "Request more capacity" })).toHaveAttribute("href", "/gpu-requests/new?reservation=reservation-1");
    expect(screen.queryByText(/balance|credit/i)).not.toBeInTheDocument();
  });

  it("says a reservation that hasn't started yet starts on its first day, and one that has is active", () => {
    setup({ reservations: [RESERVATION, { ...RESERVATION, id: "reservation-2", startsAt: "2026-12-01T00:00:00.000Z" }], selectedId: "reservation-2" });
    expect(screen.getByText("Active")).toBeInTheDocument();
  });

  it("says a reservation is ended from the midnight after its last day, however the stats read", () => {
    setup({
      reservations: [{ ...RESERVATION, startsAt: "2025-12-01T00:00:00.000Z", endsAt: "2026-12-01T00:00:00.000Z" }]
    });

    expect(screen.getByText("Ended", { selector: "[class*=shrink-0]" })).toBeInTheDocument();
    expect(screen.queryByText("Active")).not.toBeInTheDocument();
  });

  it("offers no more capacity on a reservation that ended", () => {
    setup({ reservations: [{ ...RESERVATION, startsAt: "2025-12-01T00:00:00.000Z", endsAt: "2026-12-17T00:00:00.000Z" }] });

    expect(screen.queryByRole("link", { name: "Request more capacity" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "New deployment" })).toBeInTheDocument();
  });

  it("keeps a reservation active through its last day", () => {
    setup({ reservations: [{ ...RESERVATION, startsAt: "2025-12-01T00:00:00.000Z", endsAt: "2026-12-18T00:00:00.000Z" }] });

    expect(screen.getByText("Active")).toBeInTheDocument();
  });

  it("shows the reservation the link names, and links to the team's other reservations", () => {
    setup({ reservations: [RESERVATION, { ...RESERVATION, id: "reservation-2", gpuCount: 8, gpuModel: "A100" }], selectedId: "reservation-2" });

    expect(screen.getByRole("heading", { name: "8× A100" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Request more capacity" })).toHaveAttribute("href", "/gpu-requests/new?reservation=reservation-2");
    expect(screen.queryByRole("heading", { name: "16× H100" })).not.toBeInTheDocument();
    const picker = screen.getByRole("navigation", { name: "Reservations" });
    expect(within(picker).getByRole("link", { current: "page" })).toHaveTextContent("8× A100");
    expect(within(picker).getByRole("link", { name: /16× H100/ })).toHaveAttribute("href", "/reservation?id=reservation-1");
  });

  it("shows the team's first reservation when the link names none, or one it doesn't have, with no picker for a single one", () => {
    setup({ reservations: [RESERVATION], selectedId: "unknown" });

    expect(screen.getByRole("heading", { name: "16× H100" })).toBeInTheDocument();
    expect(screen.getByText("Starts Jan 1, 2027")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Reservations" })).not.toBeInTheDocument();
  });

  it("says the team has no reservation when it has none, or the flag is off", () => {
    setup({ reservations: [] });
    expect(screen.getByText("This team has no reservation.")).toBeInTheDocument();
  });

  it("says the team has no reservation when the query was never asked", () => {
    setup({});
    expect(screen.getByText("This team has no reservation.")).toBeInTheDocument();
  });

  it("hides a reservation while the flag is off", () => {
    setup({ reservations: [RESERVATION], isEnabled: false });

    expect(screen.getByText("This team has no reservation.")).toBeInTheDocument();
    expect(screen.queryByText("16× H100")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Request more capacity" })).not.toBeInTheDocument();
  });

  it.each(["member", "viewer"] as const)("tells a %s that only owners and billing members see the reservation, instead of saying there is none", role => {
    setup({ role });

    expect(screen.getByText("Ask a team owner or a billing member to see this team's reservation.")).toBeInTheDocument();
    expect(screen.queryByText("This team has no reservation.")).not.toBeInTheDocument();
  });

  it.each(["owner", "admin", "billing"] as const)("shows the reservation to a %s", role => {
    setup({ reservations: [RESERVATION], role });

    expect(screen.getByRole("heading", { name: "16× H100" })).toBeInTheDocument();
    expect(screen.queryByText(/Ask a team owner/)).not.toBeInTheDocument();
  });

  it("says there is no reservation to a member while the flag is off", () => {
    setup({ role: "member", isEnabled: false });

    expect(screen.getByText("This team has no reservation.")).toBeInTheDocument();
    expect(screen.queryByText(/Ask a team owner/)).not.toBeInTheDocument();
  });

  it("says when the reservation can't be loaded", () => {
    setup({ isError: true });

    expect(screen.getByText(/Couldn't load your reservation/)).toBeInTheDocument();
  });

  it("waits while the reservation loads", () => {
    setup({ isLoading: true });

    expect(screen.queryByText("This team has no reservation.")).not.toBeInTheDocument();
    expect(screen.queryByText(/Couldn't load/)).not.toBeInTheDocument();
  });

  function stat(label: string) {
    return screen.getByText(label).nextElementSibling?.textContent;
  }

  function setup(input: {
    reservations?: TeamReservation[];
    selectedId?: string;
    isEnabled?: boolean;
    isLoading?: boolean;
    isError?: boolean;
    role?: OrganizationRole;
  }) {
    const dependencies: typeof DEPENDENCIES = {
      Layout: (({ children }: { children: ReactNode }) => <>{children}</>) as typeof DEPENDENCIES.Layout,
      SettingsLayout: (({ children, description, headerActions }: { children: ReactNode; description?: ReactNode; headerActions?: ReactNode }) => (
        <>
          <p>{description}</p>
          {headerActions}
          {children}
        </>
      )) as typeof DEPENDENCIES.SettingsLayout,
      useSelectedReservationId: () => input.selectedId,
      useActiveOrganization: () =>
        mock<ReturnType<typeof DEPENDENCIES.useActiveOrganization>>({ activeOrganization: mock({ name: "Acme Corp", role: input.role ?? "owner" }) }),
      useFlag: () => input.isEnabled ?? true,
      useTeamReservationsQuery: () =>
        Object.assign(mock<ReturnType<typeof DEPENDENCIES.useTeamReservationsQuery>>(), {
          data: input.reservations,
          isLoading: input.isLoading ?? false,
          isError: input.isError ?? false
        }),
      useNow: () => new Date("2026-12-18T12:00:00.000Z")
    };

    return render(<ReservationPage dependencies={dependencies} />);
  }
});

const RESERVATION: TeamReservation = {
  id: "reservation-1",
  providerAddress: "akash1provider",
  gpuModel: "H100",
  gpuCount: 16,
  startsAt: "2027-01-01T00:00:00.000Z",
  endsAt: "2027-12-31T00:00:00.000Z",
  monthlyFeeCents: 2_430_000
};
