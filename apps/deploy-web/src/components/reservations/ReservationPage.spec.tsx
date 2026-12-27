import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { OrganizationRole } from "@src/types/organization";
import type { ApiProviderList } from "@src/types/provider";
import { reservedProviderName } from "./reservationFormat";
import type { DEPENDENCIES } from "./ReservationPage";
import { ReservationPage } from "./ReservationPage";
import type { ReservationRun } from "./useReservedDeployments";

import { render, screen, within } from "@testing-library/react";

describe(ReservationPage.name, () => {
  it("shows what is reserved, the monthly fee and the time left, with no credit balance", () => {
    setup({ reservations: [RESERVATION] });

    expect(stat("Reserved")).toBe("16 GPUs");
    expect(stat("Monthly fee")).toBe("$24,300");
    expect(stat("Time left")).toBe("12 months");
    expect(screen.getByRole("heading", { name: "16× H100" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "akash1provider" })).toHaveAttribute("href", expect.stringContaining("/providers/akash1provider"));
    expect(screen.getByText("Jan 1, 2027 – Dec 31, 2027")).toBeInTheDocument();
    expect(screen.getByText("16 H100 GPUs on akash1provider, held for Acme Corp starts Jan 1, 2027. Each month is invoiced to the team.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "New deployment" })).toHaveAttribute("href", "/new-deployment?reservation=reservation-1");
    expect(screen.getByRole("link", { name: "Request more capacity" })).toHaveAttribute("href", "/gpu-requests/new?reservation=reservation-1");
    expect(screen.queryByText(/balance|credit/i)).not.toBeInTheDocument();
  });

  it("names the provider by its host and region, and says one GPU, not one GPUs", () => {
    setup({
      reservations: [{ ...RESERVATION, gpuCount: 1, startsAt: "2026-12-01T00:00:00.000Z" }],
      provider: { name: null, hostUri: "https://provider.dallas.example:8443", ipRegion: "Texas" }
    });

    expect(stat("Reserved")).toBe("1 GPU");
    expect(screen.getByRole("link", { name: "provider.dallas.example" })).toBeInTheDocument();
    expect(screen.getByText("Texas")).toBeInTheDocument();
    expect(
      screen.getByText("1 H100 GPU on provider.dallas.example, held for Acme Corp until Dec 31, 2027. Each month is invoiced to the team.")
    ).toBeInTheDocument();
  });

  it("shows how many reserved GPUs run now and the deployments running on the reservation", () => {
    setup({
      reservations: [{ ...RESERVATION, startsAt: "2026-12-01T00:00:00.000Z" }],
      runs: [
        { dseq: "101", name: "train-run", gpuCount: 4 },
        { dseq: "102", name: null, gpuCount: 2 }
      ]
    });

    expect(stat("In use now")).toBe("6 of 16");
    expect(screen.getByText("6 in use · 10 free")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "6 of 16 in use" })).toBeInTheDocument();
    expect(screen.getByRole("progressbar").firstElementChild).toHaveStyle({ transform: "translateX(-62.5%)" });
    const table = screen.getByRole("table");
    expect(within(table).getByRole("link", { name: "train-run" })).toHaveAttribute("href", "/deployments/101?reservation=reservation-1");
    expect(within(table).getByRole("link", { name: "102" })).toHaveAttribute("href", "/deployments/102?reservation=reservation-1");
    expect(within(table).getAllByRole("row")[2]).toHaveTextContent("2× H100");
  });

  it("says nothing runs on a reservation yet", () => {
    setup({ reservations: [{ ...RESERVATION, startsAt: "2026-12-01T00:00:00.000Z" }], runs: [] });

    expect(stat("In use now")).toBe("0 of 16");
    expect(screen.getByText(/Nothing runs on it yet/)).toBeInTheDocument();
  });

  it("counts no use while the deployments load", () => {
    setup({ reservations: [{ ...RESERVATION, startsAt: "2026-12-01T00:00:00.000Z" }], runs: undefined });

    expect(stat("In use now")).toBe("-");
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.queryByText(/in use ·/)).not.toBeInTheDocument();
    expect(screen.queryByText("Running on your reservation")).not.toBeInTheDocument();
  });

  it("counts no use before the reservation starts", () => {
    setup({ reservations: [RESERVATION], runs: [{ dseq: "101", name: "x", gpuCount: 4 }] });

    expect(stat("In use now")).toBe("-");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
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
    expect(within(picker).getByRole("link", { name: /16× H100/ })).toHaveTextContent("16× H100 · starts Jan 1, 2027");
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
    provider?: { name: string | null; hostUri: string; ipRegion: string };
    runs?: ReservationRun[];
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
      useNow: () => new Date("2026-12-18T12:00:00.000Z"),
      useReservationRuns: () => ("runs" in input ? input.runs : undefined),
      useReservedProviderNames: () => {
        const provider = input.provider && mock<ApiProviderList>({ owner: RESERVATION.providerAddress, ...input.provider });
        return { name: address => reservedProviderName(provider, address), provider: () => provider };
      }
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
