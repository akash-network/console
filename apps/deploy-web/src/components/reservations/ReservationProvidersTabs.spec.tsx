import { useEffect } from "react";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { ApiProviderList } from "@src/types/provider";
import type { DEPENDENCIES } from "./ReservationProvidersTabs";
import { ReservationProvidersTabs } from "./ReservationProvidersTabs";

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

describe(ReservationProvidersTabs.name, () => {
  it("shows only the explorer, with no tabs, and looks up no provider when the flag is off", () => {
    const { useProvidersByAddresses } = setup({ reservations: [RESERVATION], isEnabled: false });

    expect(screen.getByText("explorer")).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(useProvidersByAddresses).toHaveBeenCalledWith([], { enabled: false });
    expect(screen.queryByRole("tabpanel")).not.toBeInTheDocument();
  });

  it("shows only the explorer when the team has no reservation or they are loading", () => {
    setup({ reservations: [] });
    setup({ reservations: undefined });

    expect(screen.getAllByText("explorer")).toHaveLength(2);
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "Providers in your reservation" })).not.toBeInTheDocument();
    screen.getAllByRole("tabpanel").forEach(panel => expect(panel).not.toHaveClass("pt-4", "mt-4"));
  });

  it("keeps the explorer mounted when the team's reservations load after it", () => {
    const { rerenderWith, explorerMounts } = setup({ reservations: undefined });

    rerenderWith({ reservations: [RESERVATION] });

    expect(screen.getByRole("tablist")).toBeInTheDocument();
    expect(screen.getByText("explorer")).toBeInTheDocument();
    expect(explorerMounts).toHaveBeenCalledTimes(1);
  });

  it("pins each reserved provider above the explorer, with its badge, region, GPUs reserved and uptime", () => {
    const { useProvidersByAddresses } = setup({
      reservations: [RESERVATION, { ...RESERVATION, id: "reservation-2", gpuModel: "A100", gpuCount: 8 }, { ...RESERVATION, id: "reservation-3", gpuCount: 4 }],
      providers: [
        mock<ApiProviderList>({
          owner: "akash1provider",
          name: "Provider One",
          hostUri: "https://provider.example.com",
          ipRegion: "Region A",
          uptime30d: 0.998
        })
      ]
    });

    expect(useProvidersByAddresses).toHaveBeenCalledWith(["akash1provider"], { enabled: true });
    expect(screen.getByRole("tab", { name: "All providers", selected: true })).toBeInTheDocument();
    expect(screen.getByText("Your provider is pinned to the top")).toBeInTheDocument();
    const row = within(screen.getByRole("table", { name: "Providers in your reservation" })).getAllByRole("row")[1];
    expect(row).toHaveTextContent("Provider OneIn your reservationhttps://provider.example.comRegion AH100, A10028 reserved99.8%");
    expect(within(row).getByRole("link", { name: "Provider One" })).toHaveAttribute("href", expect.stringContaining("/providers/akash1provider"));
    expect(screen.getByRole("table", { name: "Providers in your reservation" }).compareDocumentPosition(screen.getByText("explorer"))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
  });

  it("falls back to the address while a provider can't be looked up", () => {
    setup({ reservations: [RESERVATION, { ...RESERVATION, id: "reservation-2", providerAddress: "akash1other" }] });

    const rows = within(screen.getByRole("table", { name: "Providers in your reservation" }))
      .getAllByRole("row")
      .slice(1);
    expect(rows.map(row => row.textContent)).toEqual([
      "akash1providerIn your reservationakash1provider—H10016 reserved—",
      "akash1otherIn your reservationakash1other—H10016 reserved—"
    ]);
    expect(screen.getByText("Your 2 providers are pinned to the top")).toBeInTheDocument();
  });

  it("names a provider by its host when it has no name", () => {
    setup({ reservations: [RESERVATION], providers: [mock<ApiProviderList>({ owner: "akash1provider", name: null, hostUri: "https://host.example.com" })] });

    expect(screen.getByRole("link", { name: "https://host.example.com" })).toBeInTheDocument();
  });

  it("shows only the reserved providers on their tab", async () => {
    setup({ reservations: [RESERVATION] });

    await userEvent.click(screen.getByRole("tab", { name: "In your reservation · 1" }));

    expect(screen.getByRole("tab", { name: "In your reservation · 1", selected: true })).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Providers in your reservation" })).toBeInTheDocument();
    expect(screen.queryByText("explorer")).not.toBeInTheDocument();
  });

  it("pins and counts only reservations that have started and not ended", () => {
    setup({
      reservations: [
        RESERVATION,
        { ...RESERVATION, id: "reservation-ended", gpuCount: 8, endsAt: "2026-12-20T00:00:00.000Z" },
        { ...RESERVATION, id: "reservation-upcoming", gpuCount: 4, startsAt: "2027-01-01T00:00:00.000Z" },
        { ...RESERVATION, id: "reservation-ended-elsewhere", providerAddress: "akash1other", endsAt: "2026-12-20T00:00:00.000Z" }
      ]
    });

    const rows = within(screen.getByRole("table", { name: "Providers in your reservation" }))
      .getAllByRole("row")
      .slice(1);
    expect(rows.map(row => row.textContent)).toEqual(["akash1providerIn your reservationakash1provider—H10016 reserved—"]);
  });

  it("shows only the explorer when every reservation has ended", () => {
    setup({ reservations: [{ ...RESERVATION, endsAt: "2026-12-20T00:00:00.000Z" }] });

    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  });

  function setup(input: { reservations?: TeamReservation[]; providers?: ApiProviderList[]; isEnabled?: boolean }) {
    const useProvidersByAddresses = vi.fn<typeof DEPENDENCIES.useProvidersByAddresses>(() => ({
      data: input.providers ?? [],
      isLoading: false,
      isFetching: false
    }));
    const explorerMounts = vi.fn();
    const dependenciesFor = (reservations: TeamReservation[] | undefined): typeof DEPENDENCIES => ({
      useFlag: flag => flag === "reservations" && (input.isEnabled ?? true),
      useTeamReservationsQuery: () => mock<ReturnType<typeof DEPENDENCIES.useTeamReservationsQuery>>({ data: reservations }),
      useProvidersByAddresses,
      useNow: () => new Date("2026-12-22T12:00:00.000Z")
    });
    const Explorer = () => {
      useEffect(() => explorerMounts(), []);
      return <p>explorer</p>;
    };
    const tree = (reservations: TeamReservation[] | undefined) => (
      <ReservationProvidersTabs dependencies={dependenciesFor(reservations)}>
        <Explorer />
      </ReservationProvidersTabs>
    );

    const { rerender } = render(tree(input.reservations));

    return { useProvidersByAddresses, explorerMounts, rerenderWith: (next: { reservations?: TeamReservation[] }) => rerender(tree(next.reservations)) };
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
