import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { LeaseDto } from "@src/types/deployment";
import type { DEPENDENCIES } from "./useReservedDeployments";
import { useActiveReservations, useDeploymentReservation } from "./useReservedDeployments";

import { renderHook } from "@testing-library/react";

describe("useReservedDeployments", () => {
  describe(useActiveReservations.name, () => {
    it("lists only the reservations active now", () => {
      const { result } = setup({ reservations: [RESERVATION, UPCOMING] });
      expect(result.current.active).toEqual([RESERVATION]);
    });

    it("lists none while the flag is off, even with reservations loaded", () => {
      const { result } = setup({ reservations: [RESERVATION], isEnabled: false });
      expect(result.current.active).toEqual([]);
    });

    it("lists none before the reservations load", () => {
      const { result } = setup({ reservations: undefined });
      expect(result.current.active).toEqual([]);
    });
  });

  describe(useDeploymentReservation.name, () => {
    it("finds the reservation on the provider of the deployment's live GPU lease", () => {
      const { result } = setup({ reservations: [RESERVATION], leases: [mock<LeaseDto>({ provider: "akash1provider", state: "active", gpuAmount: 8 })] });
      expect(result.current.ofDeployment).toBe(RESERVATION);
    });

    it("finds none without leases or with the flag off", () => {
      expect(setup({ reservations: [RESERVATION], leases: null }).result.current.ofDeployment).toBeUndefined();
      expect(
        setup({ reservations: [RESERVATION], isEnabled: false, leases: [mock<LeaseDto>({ provider: "akash1provider", state: "active", gpuAmount: 8 })] }).result.current
          .ofDeployment
      ).toBeUndefined();
    });
  });

  function setup(input: { reservations?: TeamReservation[]; isEnabled?: boolean; leases?: LeaseDto[] | null }) {
    const dependencies: typeof DEPENDENCIES = {
      useFlag: () => input.isEnabled ?? true,
      useTeamReservationsQuery: () => Object.assign(mock<ReturnType<typeof DEPENDENCIES.useTeamReservationsQuery>>(), { data: input.reservations }),
      useNow: () => new Date("2026-12-18T12:00:00.000Z")
    };

    return renderHook(() => ({
      active: useActiveReservations(dependencies),
      ofDeployment: useDeploymentReservation(input.leases, dependencies)
    }));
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

const UPCOMING: TeamReservation = { ...RESERVATION, id: "reservation-2", startsAt: "2027-01-01" };
