import { describe, expect, it, vi } from "vitest";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import { previewUsage } from "./reservationPreview";
import type { DEPENDENCIES } from "./ReservationUsageSection";
import { ReservationUsageSection } from "./ReservationUsageSection";

import { render, screen, within } from "@testing-library/react";

describe(ReservationUsageSection.name, () => {
  it("renders nothing without a reservation running today, which is all the flag being off ever gives", () => {
    expect(setup({ reservations: [] }).container).toBeEmptyDOMElement();
  });

  it("labels the section a preview and shows hours used of reserved, idle hours, hours beyond and the term left", () => {
    setup({ reservations: [RESERVATION] });

    expect(screen.getByRole("heading", { name: "Reservation" })).toBeInTheDocument();
    expect(screen.getByText("Preview data")).toBeInTheDocument();
    expect(screen.getByText("Sample numbers built from your reservation, not your team's real usage yet.")).toBeInTheDocument();
    expect(tile("GPU hours used")).toHaveTextContent("5,702of 11,520 reserved · 49%");
    expect(tile("Idle GPU hours")).toHaveTextContent("5,818Reserved but not running");
    expect(tile("Beyond reservation")).toHaveTextContent("0 GPU-hrsRun past your reserved GPUs");
    expect(tile("Term left")).toHaveTextContent("12 monthsEnds Dec 31, 2027");
  });

  it("names each provider by its host, not its address", () => {
    const reservation = { ...RESERVATION, startsAt: "2026-12-01T00:00:00.000Z" };
    setup({ reservations: [reservation], names: { [reservation.providerAddress]: "provider.dallas.example" } });

    expect(within(screen.getByRole("list", { name: "Usage by provider" })).getByText("provider.dallas.example")).toBeInTheDocument();
    expect(screen.queryByText(reservation.providerAddress)).not.toBeInTheDocument();
  });

  it("shows no preview label once the data is real", () => {
    setup({ reservations: [RESERVATION], isPreview: false });

    expect(screen.queryByText("Preview data")).not.toBeInTheDocument();
    expect(screen.queryByText(/not your team's real usage yet/)).not.toBeInTheDocument();
  });

  it("reads the term left from the reservation that ends last, and 0% of nothing reserved yet", () => {
    setup({ reservations: [{ ...RESERVATION, startsAt: "2027-01-01T00:00:00.000Z", endsAt: "2028-12-31T00:00:00.000Z" }, RESERVATION] });

    expect(tile("Term left")).toHaveTextContent("24 monthsEnds Dec 31, 2028");

    setup({ reservations: [{ ...RESERVATION, startsAt: "2027-01-01T00:00:00.000Z" }] });

    expect(screen.getAllByRole("group", { name: "GPU hours used" })[1]).toHaveTextContent("0of 0 reserved · 0%");
  });

  it("draws one bar a day against the reserved line", () => {
    setup({ reservations: [RESERVATION] });

    const chart = screen.getByRole("img", { name: "Daily GPU hours against reserved" });
    const bars = chart.querySelectorAll("[title]");
    expect(bars).toHaveLength(30);
    expect(bars[0]).toHaveAttribute("title", "2026-11-19: 157 GPU-hours");
    expect(bars[0]).toHaveStyle({ height: `${(157 / 384) * 100}%` });
    expect(within(chart).getByTestId("reserved-line")).toHaveStyle({ bottom: "100%" });
    expect(screen.getByText(/The line is what you reserved: 384 GPU-hours a day\./)).toBeInTheDocument();
  });

  it("lists every day's GPU hours in a table screen readers can read", () => {
    setup({ reservations: [RESERVATION] });

    const table = screen.getByRole("table", { name: "Daily GPU hours" });
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(31);
    expect(rows[1]).toHaveTextContent("2026-11-19157");
  });

  it("lists each provider with its GPUs, hours used and share of its reserved hours", () => {
    setup({ reservations: [RESERVATION, { ...RESERVATION, id: "reservation-2", providerAddress: "akash1other", gpuModel: "A100", gpuCount: 8 }] });

    const rows = within(screen.getByRole("list", { name: "Usage by provider" })).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("akash1provider16× H1005,702 GPU-hrs49%");
    expect(rows[1]).toHaveTextContent(/^akash1other8× A100[\d,]+ GPU-hrs\d+%$/);
  });

  it("lists a provider once per GPU model it holds, each row under its own key", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    setup({
      reservations: [
        { ...RESERVATION, gpuCount: 8 },
        { ...RESERVATION, id: "reservation-2", gpuModel: "A100", gpuCount: 8 }
      ]
    });

    const rows = within(screen.getByRole("list", { name: "Usage by provider" })).getAllByRole("listitem");
    expect(rows.map(row => within(row).getByText(/×/).textContent)).toEqual(["8× H100", "8× A100"]);
    expect(consoleError.mock.calls.flat().join(" ")).not.toMatch(/same key/);
    consoleError.mockRestore();
  });

  function tile(label: string) {
    return screen.getByRole("group", { name: label });
  }

  function setup(input: { reservations: TeamReservation[]; isPreview?: boolean; names?: Record<string, string> }) {
    const dependencies: typeof DEPENDENCIES = {
      useActiveReservations: () => input.reservations,
      useReservationUsagePreview: (reservations, now) => ({ data: previewUsage(reservations, now), isPreview: input.isPreview ?? true }),
      useNow: () => new Date("2026-12-18T12:00:00.000Z"),
      useReservedProviderNames: () => ({ name: address => input.names?.[address] ?? address, provider: () => undefined })
    };

    return render(<ReservationUsageSection dependencies={dependencies} />);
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
