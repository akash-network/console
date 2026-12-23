import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { OrganizationOutput } from "@src/types/organization";
import type { DEPENDENCIES } from "./useActiveReservations";
import { useActiveReservations } from "./useActiveReservations";
import { useTickingNow } from "./useTickingNow";

import { act, renderHook } from "@testing-library/react";

describe(useActiveReservations.name, () => {
  it("returns the team's reservations running today, leaving out ended and upcoming ones", () => {
    const { result } = setup({ reservations: [ENDED, ACTIVE, UPCOMING] });

    expect(result.current).toEqual([ACTIVE]);
  });

  it("returns none while the flag is off, even when the team has a running reservation", () => {
    const { result } = setup({ reservations: [ACTIVE], isEnabled: false });

    expect(result.current).toEqual([]);
  });

  it("returns none for a personal account or with no organization", () => {
    expect(setup({ reservations: [ACTIVE], organizationType: "personal" }).result.current).toEqual([]);
    expect(setup({ reservations: [ACTIVE], organizationType: null }).result.current).toEqual([]);
  });

  it("returns none when the team's reservations have ended or not started, or haven't loaded", () => {
    expect(setup({ reservations: [ENDED, UPCOMING] }).result.current).toEqual([]);
    expect(setup({ reservations: undefined }).result.current).toEqual([]);
  });

  it("drops a reservation that ends and adds one that starts while the page stays open", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T23:59:30.000Z"));
    const endingToday = { ...ACTIVE, id: "reservation-ending", endsAt: "2026-12-18T00:00:00.000Z" };
    const startingTomorrow = { ...ACTIVE, id: "reservation-starting", startsAt: "2026-12-19T00:00:00.000Z" };
    const { result } = setup({ reservations: [endingToday, startingTomorrow], useTickingNow });

    try {
      expect(result.current).toEqual([endingToday]);
      act(() => vi.advanceTimersByTime(60_000));
      expect(result.current).toEqual([startingTomorrow]);
    } finally {
      vi.useRealTimers();
    }
  });

  function setup(input: {
    reservations: TeamReservation[] | undefined;
    isEnabled?: boolean;
    organizationType?: OrganizationOutput["type"] | null;
    useTickingNow?: typeof DEPENDENCIES.useTickingNow;
  }) {
    const organizationType = input.organizationType === undefined ? "team" : input.organizationType;
    const dependencies: typeof DEPENDENCIES = {
      useFlag: flag => flag === "reservations" && (input.isEnabled ?? true),
      useActiveOrganization: () =>
        mock<ReturnType<typeof DEPENDENCIES.useActiveOrganization>>({
          activeOrganization: organizationType ? mock<OrganizationOutput>({ type: organizationType }) : undefined
        }),
      useTeamReservationsQuery: () => Object.assign(mock<ReturnType<typeof DEPENDENCIES.useTeamReservationsQuery>>(), { data: input.reservations }),
      useTickingNow: input.useTickingNow ?? (() => NOW.getTime())
    };

    return renderHook(() => useActiveReservations({ dependencies }));
  }
});

const NOW = new Date("2026-12-18T12:00:00.000Z");

const ACTIVE: TeamReservation = {
  id: "reservation-active",
  providerAddress: "akash1provider",
  gpuModel: "H100",
  gpuCount: 16,
  startsAt: "2026-01-01T00:00:00.000Z",
  endsAt: "2027-12-31T00:00:00.000Z",
  monthlyFeeCents: 100
};

const ENDED: TeamReservation = { ...ACTIVE, id: "reservation-ended", startsAt: "2025-01-01T00:00:00.000Z", endsAt: "2025-12-31T00:00:00.000Z" };

const UPCOMING: TeamReservation = { ...ACTIVE, id: "reservation-upcoming", startsAt: "2027-01-01T00:00:00.000Z" };
