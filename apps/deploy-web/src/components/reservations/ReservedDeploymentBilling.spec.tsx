import { describe, expect, it } from "vitest";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import { ReservedDeploymentBilling } from "./ReservedDeploymentBilling";

import { render, screen } from "@testing-library/react";

describe(ReservedDeploymentBilling.name, () => {
  it("says the deployment runs on the reservation, draws no balance and has no runtime limit until the term ends", () => {
    setup({ runtimeLimitHours: null });

    expect(screen.getByText("Included in your reservation")).toBeInTheDocument();
    expect(screen.getByText("Preview data")).toBeInTheDocument();
    expect(screen.getByText("Runs on 6 of the 32 H100s reserved for your team. Nothing is drawn from a balance.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View reservation" })).toHaveAttribute("href", "/reservation?id=reservation-1");
    expect(screen.getByText("Runtime limit")).toBeInTheDocument();
    expect(screen.getByText("None. It keeps running until you close it or the reservation ends on Dec 31, 2027.")).toBeInTheDocument();
  });

  it("says nothing about the runtime limit before the deployment's settings load", () => {
    setup({ runtimeLimitHours: undefined });
    expect(screen.queryByText("Runtime limit")).not.toBeInTheDocument();
  });

  it("leaves the runtime limit to the section that shows the one set", () => {
    setup({ runtimeLimitHours: 12 });

    expect(screen.getByText("Included in your reservation")).toBeInTheDocument();
    expect(screen.queryByText("Runtime limit")).not.toBeInTheDocument();
    expect(screen.queryByText(/None\. It keeps running/)).not.toBeInTheDocument();
  });

  function setup(input: { runtimeLimitHours: number | null | undefined }) {
    return render(<ReservedDeploymentBilling reservation={RESERVATION} gpuCount={6} runtimeLimitHours={input.runtimeLimitHours} />);
  }
});

const RESERVATION: TeamReservation = {
  id: "reservation-1",
  providerAddress: "akash1provider",
  gpuModel: "H100",
  gpuCount: 32,
  startsAt: "2026-01-01",
  endsAt: "2027-12-31",
  monthlyFeeCents: 100
};
