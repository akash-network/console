import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { LeaseDto, ListedDeploymentDto } from "@src/types/deployment";
import type { DEPENDENCIES } from "./useReservedDeployments";
import { useDeploymentReservation, useReservationAllocation, useReservationRuns } from "./useReservedDeployments";

import { renderHook } from "@testing-library/react";

describe("useReservedDeployments", () => {
  describe(useReservationAllocation.name, () => {
    it("shares the reservation among all the team's active deployments", () => {
      const deployments = [mock<ListedDeploymentDto>({ dseq: "5", leases: [gpuLease(8)] }), mock<ListedDeploymentDto>({ dseq: "6", leases: undefined })];
      const { result } = setup({ reservations: [RESERVATION], activeDeployments: deployments });

      expect(result.current.allocation?.get("5")).toEqual({ reservation: RESERVATION, gpuCount: 8 });
      expect(result.current.allocation?.has("6")).toBe(false);
    });

    it("is undefined when the team has more active deployments than one page holds", () => {
      const deployments = [mock<ListedDeploymentDto>({ dseq: "5", leases: [gpuLease(8)] })];
      expect(setup({ reservations: [RESERVATION], activeDeployments: deployments, hasNextPage: true }).result.current.allocation).toBeUndefined();
      expect(setup({ reservations: [RESERVATION], leases: [gpuLease(8)], hasNextPage: true }).result.current.ofDeployment).toBeUndefined();
      expect(setup({ reservations: [RESERVATION], activeDeployments: deployments, total: 2 }).result.current.allocation).toBeUndefined();
      expect(setup({ reservations: [RESERVATION], activeDeployments: deployments, total: 1 }).result.current.allocation?.size).toBe(1);
    });

    it("is undefined when the list refused a search that broad, and empty usage when the page is empty", () => {
      const deployments = [mock<ListedDeploymentDto>({ dseq: "5", leases: [gpuLease(8)] })];
      expect(setup({ reservations: [RESERVATION], activeDeployments: deployments, isSearchTooBroad: true }).result.current.allocation).toBeUndefined();
      expect(setup({ reservations: [RESERVATION], leases: [gpuLease(8)], isSearchTooBroad: true }).result.current.ofDeployment).toBeUndefined();
      expect(setup({ reservations: [RESERVATION], activeDeployments: [] }).result.current.allocation?.size).toBe(0);
    });

    it("is undefined while a live GPU lease on a reserved provider has no recorded GPUs", () => {
      const unrecorded = mock<ListedDeploymentDto>({ dseq: "5", leases: [unrecordedLease(8)] });
      const recorded = mock<ListedDeploymentDto>({ dseq: "6", leases: [gpuLease(8)] });

      expect(setup({ reservations: [RESERVATION], activeDeployments: [unrecorded, recorded] }).result.current.allocation).toBeUndefined();
      expect(setup({ reservations: [RESERVATION], leases: [unrecordedLease(8)] }).result.current.ofDeployment).toBeUndefined();
    });

    it("is undefined before the active deployments load or without an active reservation", () => {
      expect(setup({ reservations: [RESERVATION], activeDeployments: null }).result.current.allocation).toBeUndefined();
      expect(setup({ reservations: [] }).result.current.allocation).toBeUndefined();
    });
  });

  describe(useDeploymentReservation.name, () => {
    it("puts the deployment on the reservation of its live GPU lease's provider, with its GPUs", () => {
      const { result } = setup({ reservations: [RESERVATION], leases: [gpuLease(8)] });
      expect(result.current.ofDeployment).toEqual({ reservation: RESERVATION, gpuCount: 8 });
    });

    it("leaves the deployment off once older active deployments have taken every reserved GPU", () => {
      const reservation = { ...RESERVATION, gpuCount: 8 };
      const older = mock<ListedDeploymentDto>({ dseq: "5", leases: [gpuLease(8)] });

      expect(setup({ reservations: [reservation], leases: [gpuLease(8)], activeDeployments: [older] }).result.current.ofDeployment).toBeUndefined();
    });

    it("counts the deployment's own leases over the copy the list holds", () => {
      const stale = mock<ListedDeploymentDto>({ dseq: DSEQ, leases: [gpuLease(32)] });
      expect(setup({ reservations: [RESERVATION], leases: [gpuLease(4)], activeDeployments: [stale] }).result.current.ofDeployment?.gpuCount).toBe(4);
    });

    it("finds none without leases, without an active reservation or before the active deployments load", () => {
      expect(setup({ reservations: [RESERVATION], leases: null }).result.current.ofDeployment).toBeUndefined();
      expect(setup({ reservations: [], leases: [gpuLease(8)] }).result.current.ofDeployment).toBeUndefined();
      expect(setup({ reservations: [RESERVATION], leases: [gpuLease(8)], activeDeployments: null }).result.current.ofDeployment).toBeUndefined();
    });

    it("asks for the active deployments only while a reservation is active", () => {
      expect(setup({ reservations: [], leases: [gpuLease(8)] }).useDeploymentsListQuery).toHaveBeenCalledWith(
        { state: "active", search: "", skip: 0, limit: 100 },
        { enabled: false }
      );
      expect(setup({ reservations: [RESERVATION], leases: [gpuLease(8)] }).useDeploymentsListQuery).toHaveBeenCalledWith(expect.anything(), { enabled: true });
    });
  });

  describe(useReservationRuns.name, () => {
    it("lists the deployments on the reservation with their name and GPUs, and leaves out the rest", () => {
      const deployments = [
        mock<ListedDeploymentDto>({ dseq: "5", name: "train-run", leases: [gpuLease(8)] }),
        mock<ListedDeploymentDto>({ dseq: "6", name: null, leases: [gpuLease(2)] }),
        mock<ListedDeploymentDto>({ dseq: "7", name: "cpu-only", leases: [] })
      ];
      const { result } = setup({
        reservations: [RESERVATION, { ...RESERVATION, id: "other", providerAddress: "akash1other" }],
        activeDeployments: deployments
      });

      expect(result.current.runs).toEqual([
        { dseq: "5", name: "train-run", gpuCount: 8 },
        { dseq: "6", name: null, gpuCount: 2 }
      ]);
    });

    it("is undefined until the deployments load, without an active reservation, or while a reserved GPU isn't recorded", () => {
      expect(setup({ reservations: [RESERVATION], activeDeployments: null }).result.current.runs).toBeUndefined();
      expect(setup({ reservations: [], activeDeployments: [] }).result.current.runs).toBeUndefined();
      expect(
        setup({ reservations: [RESERVATION], activeDeployments: [mock<ListedDeploymentDto>({ dseq: "5", leases: [unrecordedLease(1)] })] }).result.current.runs
      ).toBeUndefined();
      expect(setup({ reservations: [RESERVATION], activeDeployments: [] }).result.current.runs).toEqual([]);
    });
  });

  function setup(input: {
    reservations?: TeamReservation[];
    leases?: LeaseDto[] | null;
    activeDeployments?: ListedDeploymentDto[] | null;
    hasNextPage?: boolean;
    total?: number | null;
    isSearchTooBroad?: boolean;
  }) {
    const page =
      input.activeDeployments === null
        ? undefined
        : {
            deployments: input.activeDeployments ?? [],
            total: input.total ?? null,
            hasNextPage: input.hasNextPage ?? false,
            isSearchTooBroad: input.isSearchTooBroad ?? false
          };
    const useDeploymentsListQuery = vi.fn(() => Object.assign(mock<ReturnType<typeof DEPENDENCIES.useDeploymentsListQuery>>(), { data: page }));
    const dependencies: typeof DEPENDENCIES = {
      useActiveReservations: () => input.reservations ?? [],
      useDeploymentsListQuery
    };

    const rendered = renderHook(() => ({
      ofDeployment: useDeploymentReservation(DSEQ, input.leases, dependencies),
      allocation: useReservationAllocation(dependencies),
      runs: useReservationRuns(RESERVATION.id, dependencies)
    }));
    return { ...rendered, useDeploymentsListQuery };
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

const DSEQ = "10";

function gpuLease(gpuAmount: number) {
  return mock<LeaseDto>({
    provider: "akash1provider",
    state: "active",
    gpuAmount,
    offeredGpus: {
      gpus: [{ vendor: "nvidia", model: "h100", displayName: "H100", ram: null, interface: null, count: gpuAmount }],
      recordedAt: "2026-12-01T00:00:00.000Z"
    }
  });
}

function unrecordedLease(gpuAmount: number) {
  return Object.assign(mock<LeaseDto>({ provider: "akash1provider", state: "active", gpuAmount }), { offeredGpus: undefined, detectedGpus: undefined });
}
