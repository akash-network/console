import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { DEPENDENCIES } from "./ReservationAlertsSection";
import { ReservationAlertsSection } from "./ReservationAlertsSection";

import { render, screen, within } from "@testing-library/react";

describe(ReservationAlertsSection.name, () => {
  it("renders nothing with the flag off, no reservation, or while they load", () => {
    expect(setup({ reservations: [RESERVATION], isEnabled: false }).container).toBeEmptyDOMElement();
    expect(setup({ reservations: [] }).container).toBeEmptyDOMElement();
    expect(setup({ reservations: undefined }).container).toBeEmptyDOMElement();
  });

  it("lists the idle, overage and ending alerts as a preview, on and not editable yet", () => {
    setup({ reservations: [RESERVATION] });

    expect(screen.getByRole("heading", { name: "Reservation alerts" })).toBeInTheDocument();
    expect(screen.getByText("Preview")).toBeInTheDocument();
    const rows = within(screen.getByRole("table", { name: "Reservation alerts" }))
      .getAllByRole("row")
      .slice(1);
    expect(rows.map(row => row.textContent)).toEqual([
      "Idle GPUsA reserved GPU sits idle for 24 hoursTriggeredDefault",
      "Usage beyond reservationAnything runs past your reserved GPUsTriggeredDefault",
      "Reservation ending60 days before the term endsOkDefault"
    ]);
    expect(screen.getByRole("checkbox", { name: "Enable Idle GPUs alert" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Enable Idle GPUs alert" })).toBeDisabled();
  });

  it("says balance alerts don't apply to reserved deployments", () => {
    setup({ reservations: [RESERVATION] });

    expect(screen.getByText("Deployment Balance alerts don't apply to reserved deployments: they don't draw from a balance.")).toBeInTheDocument();
  });

  function setup(input: { reservations?: TeamReservation[]; isEnabled?: boolean }) {
    const dependencies: typeof DEPENDENCIES = {
      useFlag: flag => flag === "reservations" && (input.isEnabled ?? true),
      useTeamReservationsQuery: () => mock<ReturnType<typeof DEPENDENCIES.useTeamReservationsQuery>>({ data: input.reservations }),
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
