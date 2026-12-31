import { describe, expect, it } from "vitest";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import { capacityRequestPrefill } from "./reservationCapacityRequest";
import { timeLeft } from "./reservationFormat";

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

  it("rounds a GPU count the form can't ask for up to whole nodes, and says the count it asks for", () => {
    const prefill = capacityRequestPrefill({ ...RESERVATION, gpuCount: 4 }, NOW);

    expect(prefill.initialAnswers.gpuCount).toBe(8);
    expect(prefill.note).toBe("Starts from your reservation of 4× H100 until Dec 31, 2027, rounded up to 8 GPUs.");
  });

  it("rounds up to whole nodes when the reservation names no model", () => {
    expect(capacityRequestPrefill({ ...RESERVATION, gpuModel: "", gpuCount: 4 }, NOW).initialAnswers).toEqual({ gpuCount: 8 });
  });

  it("leaves the GPU count to the form when the reservation has none", () => {
    const prefill = capacityRequestPrefill({ ...RESERVATION, gpuCount: 0 }, NOW);

    expect(prefill.initialAnswers).toEqual({ gpuModel: "h100", otherGpuModel: "" });
    expect(prefill.note).toBe("Starts from your reservation of H100 until Dec 31, 2027.");
  });

  it.each([
    ["2028-12-18", "24_months"],
    ["2028-12-17", "12_months"],
    ["2027-12-18", "12_months"],
    ["2027-12-17", "6_months"],
    ["2027-06-18", "6_months"],
    ["2027-06-17", "month_to_month"],
    ["2026-12-01", "month_to_month"]
  ])("asks for the longest term that doesn't outlast a reservation ending %s", (endsAt, term) => {
    expect(capacityRequestPrefill({ ...RESERVATION, endsAt: `${endsAt}T00:00:00.000Z` }, NOW).initialTerm).toBe(term);
  });

  it("never asks for more months than the reservation page shows left", () => {
    const endsAt = "2027-06-17T00:00:00.000Z";

    expect(timeLeft(endsAt, NOW)).toBe("5 months");
    expect(capacityRequestPrefill({ ...RESERVATION, endsAt }, NOW).initialTerm).toBe("month_to_month");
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
