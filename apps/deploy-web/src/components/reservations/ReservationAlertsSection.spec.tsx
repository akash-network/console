import { describe, expect, it } from "vitest";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { DEPENDENCIES } from "./ReservationAlertsSection";
import { ReservationAlertsSection } from "./ReservationAlertsSection";
import { previewAlerts, previewUsage } from "./reservationPreview";

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

describe(ReservationAlertsSection.name, () => {
  it("renders nothing without a reservation running today, which is all the flag being off ever gives", () => {
    expect(setup({ reservations: [] }).container).toBeEmptyDOMElement();
  });

  it("lists the idle, overage and ending alerts as a preview that sends and saves nothing, all on", () => {
    setup({ reservations: [RESERVATION] });

    expect(screen.getByRole("heading", { name: "Reservation alerts" })).toBeInTheDocument();
    expect(screen.getByText("Preview")).toBeInTheDocument();
    expect(screen.getByText("A preview: these alerts don't send anything yet, and turning one on or off isn't saved.")).toBeInTheDocument();
    expect(screen.getByText("3 of 3 enabled")).toBeInTheDocument();
    const rows = within(screen.getByRole("table", { name: "Reservation alerts" }))
      .getAllByRole("row")
      .slice(1);
    expect(rows.map(row => row.textContent)).toEqual([
      "Idle GPUsA reserved GPU sits idle for 24 hoursTriggered",
      "Usage beyond reservationAnything runs past your reserved GPUsOk",
      "Reservation ending60 days before Dec 31, 2027Ok"
    ]);
    expect(screen.getByRole("checkbox", { name: "Enable Idle GPUs alert" })).toBeChecked();
  });

  it("turns an alert off and on again in the page only", async () => {
    setup({ reservations: [RESERVATION] });
    const idle = screen.getByRole("checkbox", { name: "Enable Idle GPUs alert" });

    await userEvent.click(idle);

    expect(idle).not.toBeChecked();
    expect(idle.closest("[role=row]")).toHaveAttribute("data-enabled", "false");
    expect(screen.getByText("2 of 3 enabled")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Enable Reservation ending alert" })).toBeChecked();

    await userEvent.click(idle);

    expect(idle).toBeChecked();
    expect(screen.getByText("3 of 3 enabled")).toBeInTheDocument();
  });

  it("shows no preview label once the alerts are real", () => {
    setup({ reservations: [RESERVATION], isPreview: false });

    expect(screen.queryByText("Preview")).not.toBeInTheDocument();
    expect(screen.queryByText(/don't send anything yet/)).not.toBeInTheDocument();
  });

  it("tells the team to keep balance alerts on reserved deployments, which still pay from the balance", () => {
    setup({ reservations: [RESERVATION] });

    expect(
      screen.getByText("Reserved deployments still take a deposit and pay from your balance, so keep their Deployment Balance alerts on.")
    ).toBeInTheDocument();
  });

  function setup(input: { reservations: TeamReservation[]; isPreview?: boolean }) {
    const dependencies: typeof DEPENDENCIES = {
      useActiveReservations: () => input.reservations,
      useReservationUsagePreview: (reservations, now) => ({ data: previewUsage(reservations, now), isPreview: true }),
      useReservationAlertsPreview: (reservations, usage, now) => ({ data: previewAlerts(reservations, usage, now), isPreview: input.isPreview ?? true }),
      useNow: () => new Date("2026-12-18T12:00:00.000Z")
    };

    return render(<ReservationAlertsSection dependencies={dependencies} />);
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
