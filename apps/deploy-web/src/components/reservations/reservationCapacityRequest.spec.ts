import { describe, expect, it } from "vitest";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import { capacityRequestPrefill } from "./reservationCapacityRequest";

describe(capacityRequestPrefill.name, () => {
  it("starts from the reservation's model and GPU count and says so", () => {
    expect(capacityRequestPrefill(RESERVATION, NOW)).toEqual({
      initialAnswers: { gpuModel: "h100", otherGpuModel: "", gpuCount: 16 },
      initialTerm: "12_months",
      note: "Starts from your reservation of 16× H100 until Dec 31, 2027."
    });
  });

  it("keeps a model the catalog doesn't list as typed", () => {
    expect(capacityRequestPrefill({ ...RESERVATION, gpuModel: "Custom9000" }, NOW).initialAnswers).toEqual({
      gpuModel: "other",
      otherGpuModel: "Custom9000",
      gpuCount: 16
    });
  });

  it.each([
    ["2028-12-17", "24_months"],
    ["2028-12-16", "12_months"],
    ["2027-12-17", "12_months"],
    ["2027-12-16", "6_months"],
    ["2027-06-17", "6_months"],
    ["2027-06-16", "month_to_month"],
    ["2026-12-01", "month_to_month"]
  ])("asks for the longest term that doesn't outlast a reservation ending %s", (endsAt, term) => {
    expect(capacityRequestPrefill({ ...RESERVATION, endsAt: `${endsAt}T00:00:00.000Z` }, NOW).initialTerm).toBe(term);
  });
});

const NOW = new Date("2026-12-18T12:00:00.000Z");

const RESERVATION: TeamReservation = {
  id: "reservation-1",
  providerAddress: "akash1provider",
  gpuModel: "H100",
  gpuCount: 16,
  startsAt: "2026-01-01T00:00:00.000Z",
  endsAt: "2027-12-31T00:00:00.000Z",
  monthlyFeeCents: 1_000_000
};
