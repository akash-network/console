import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { LeaseDto } from "@src/types/deployment";
import type { DEPENDENCIES } from "./ProjectReservationStrip";
import { ProjectReservationStrip } from "./ProjectReservationStrip";
import type { AllocatedDeployment } from "./reservedDeployments";
import { allocateReservations } from "./reservedDeployments";

import { render, screen } from "@testing-library/react";

describe(ProjectReservationStrip.name, () => {
  it("says how many reserved GPUs are free once the team's active deployments on it are taken off, as a preview", () => {
    setup({
      reservations: [RESERVATION],
      deployments: [
        deployment("1", [lease({ provider: "akash1provider", gpuAmount: 6 })]),
        deployment("2", [lease({ provider: "akash1provider", gpuAmount: 2 })]),
        deployment("3", [lease({ provider: "akash1other", gpuAmount: 4 })]),
        deployment("4", [])
      ]
    });

    expect(screen.getByText("32× H100")).toBeInTheDocument();
    expect(screen.getByText("· 24 of 32 GPUs free now")).toBeInTheDocument();
    expect(screen.getByText("Preview data")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View reservation" })).toHaveAttribute("href", "/reservation?id=reservation-1");
  });

  it("draws one strip per active reservation", () => {
    setup({ reservations: [RESERVATION, { ...RESERVATION, id: "reservation-2", gpuCount: 8, gpuModel: "A100" }], deployments: [] });

    expect(screen.getAllByRole("link", { name: "View reservation" })).toHaveLength(2);
    expect(screen.getByText("· 8 of 8 GPUs free now")).toBeInTheDocument();
  });

  it("takes a deployment's GPUs from one reservation only when two reservations share its provider", () => {
    setup({
      reservations: [
        { ...RESERVATION, gpuCount: 8 },
        { ...RESERVATION, id: "reservation-2", gpuCount: 8 }
      ],
      deployments: [deployment("1", [lease({ provider: "akash1provider", gpuAmount: 4 })])]
    });

    expect(screen.getByText("· 4 of 8 GPUs free now")).toBeInTheDocument();
    expect(screen.getByText("· 8 of 8 GPUs free now")).toBeInTheDocument();
  });

  it("leaves the free count out until the team's active deployments load", () => {
    setup({ reservations: [RESERVATION], deployments: undefined });

    expect(screen.getByText("32× H100")).toBeInTheDocument();
    expect(screen.queryByText(/GPUs free now/)).not.toBeInTheDocument();
  });

  it("draws nothing without an active reservation", () => {
    const { container } = setup({ reservations: [], deployments: [deployment("1", [lease({ provider: "akash1provider", gpuAmount: 6 })])] });
    expect(container).toBeEmptyDOMElement();
  });

  function setup(input: { reservations: TeamReservation[]; deployments: AllocatedDeployment[] | undefined }) {
    const dependencies: typeof DEPENDENCIES = {
      useActiveReservations: () => input.reservations,
      useReservationAllocation: () => (input.deployments ? allocateReservations(input.reservations, input.deployments) : undefined)
    };
    return render(<ProjectReservationStrip dependencies={dependencies} />);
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

function lease(input: { provider: string; gpuAmount: number }) {
  return mock<LeaseDto>({
    state: "active",
    ...input,
    offeredGpus: {
      gpus: [{ vendor: "nvidia", model: "h100", displayName: "H100", ram: null, interface: null, count: input.gpuAmount }],
      recordedAt: "2026-12-01T00:00:00.000Z"
    }
  });
}

function deployment(dseq: string, leases: LeaseDto[]): AllocatedDeployment {
  return { dseq, leases };
}
