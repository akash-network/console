import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { DEPENDENCIES } from "./ReservationPage";
import { ReservationPage } from "./ReservationPage";

import { render, screen } from "@testing-library/react";

describe(ReservationPage.name, () => {
  it("shows what is reserved, the monthly fee, the term and the time left, with no credit balance", () => {
    setup({ reservations: [RESERVATION] });

    expect(screen.getByRole("heading", { name: "16× H100" })).toBeInTheDocument();
    expect(stat("Reserved")).toBe("16 GPUs");
    expect(stat("Monthly fee")).toBe("$24,300");
    expect(stat("Term")).toBe("Jan 1, 2027 – Dec 31, 2027");
    expect(stat("Time left")).toBe("12 months");
    expect(screen.getByText("akash1provider")).toBeInTheDocument();
    expect(screen.getByText(/Held for your team until Dec 31, 2027/)).toBeInTheDocument();
    expect(screen.queryByText(/balance|credit/i)).not.toBeInTheDocument();
  });

  it("shows each of a team's reservations", () => {
    setup({ reservations: [RESERVATION, { ...RESERVATION, id: "reservation-2", gpuCount: 8, gpuModel: "A100" }] });

    expect(screen.getAllByRole("heading").map(heading => heading.textContent)).toEqual(["16× H100", "8× A100"]);
  });

  it("says the team has no reservation when it has none, or the flag is off", () => {
    setup({ reservations: [] });
    expect(screen.getByText("This team has no reservation.")).toBeInTheDocument();
  });

  it("hides a reservation while the flag is off", () => {
    setup({ reservations: [RESERVATION], isEnabled: false });

    expect(screen.getByText("This team has no reservation.")).toBeInTheDocument();
    expect(screen.queryByText("16× H100")).not.toBeInTheDocument();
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

  function setup(input: { reservations?: TeamReservation[]; isEnabled?: boolean; isLoading?: boolean; isError?: boolean }) {
    const dependencies: typeof DEPENDENCIES = {
      Layout: (({ children }: { children: ReactNode }) => <>{children}</>) as typeof DEPENDENCIES.Layout,
      SettingsLayout: (({ children }: { children: ReactNode }) => <>{children}</>) as typeof DEPENDENCIES.SettingsLayout,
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
