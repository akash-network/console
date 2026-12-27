import { ReadonlyURLSearchParams } from "next/navigation";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import { type DEPENDENCIES, useTabReservationId } from "./useTabReservationId";

import { renderHook } from "@testing-library/react";

describe(useTabReservationId.name, () => {
  it("names the reservation the URL names when it is one of the team's running today", () => {
    expect(setup({ search: "reservation=r1", activeIds: ["r1", "r2"] })).toBe("r1");
  });

  it("names none when the URL names no reservation", () => {
    expect(setup({ search: "", activeIds: ["r1"] })).toBeUndefined();
  });

  it("names none for a reservation that isn't the team's, or isn't running today", () => {
    expect(setup({ search: "reservation=r9", activeIds: ["r1"] })).toBeUndefined();
  });

  it("names none while the team's reservations are unknown, as with the flag off", () => {
    expect(setup({ search: "reservation=r1", activeIds: [] })).toBeUndefined();
  });

  it("names none while the page edits a template", () => {
    expect(setup({ search: "reservation=r1&templateMode=edit", activeIds: ["r1"] })).toBeUndefined();
  });

  function setup(input: { search: string; activeIds: string[] }) {
    const dependencies: typeof DEPENDENCIES = {
      useSearchParams: () => new ReadonlyURLSearchParams(new URLSearchParams(input.search)),
      useActiveReservations: () => input.activeIds.map(id => mock<TeamReservation>({ id }))
    };

    return renderHook(() => useTabReservationId(dependencies)).result.current;
  }
});
