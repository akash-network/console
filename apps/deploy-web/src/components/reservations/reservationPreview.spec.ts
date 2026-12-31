import { describe, expect, it } from "vitest";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import { PREVIEW_DAYS, previewAlerts, previewUsage, useReservationAlertsPreview, useReservationUsagePreview } from "./reservationPreview";

import { renderHook } from "@testing-library/react";

describe(previewUsage.name, () => {
  it("reserves every GPU for every hour of the last 30 days the term covers", () => {
    const usage = previewUsage([RESERVATION], NOW);

    expect(usage.days).toHaveLength(PREVIEW_DAYS);
    expect(usage.days[0].day).toBe("2026-11-19");
    expect(usage.days[PREVIEW_DAYS - 1].day).toBe("2026-12-18");
    expect(usage.reservedGpuHoursPerDay).toBe(384);
    expect(usage.days.every(day => day.reservedGpuHours === 384)).toBe(true);
    expect(usage.reservedGpuHours).toBe(384 * PREVIEW_DAYS);
  });

  it("uses between 35% and 64% of each reserved day, the rest idle, and the same numbers on every run", () => {
    const usage = previewUsage([RESERVATION], NOW);

    expect(usage.days.map(day => day.usedGpuHours).every(used => used >= Math.round(384 * 0.35) && used <= Math.round(384 * 0.64))).toBe(true);
    expect(usage.days.slice(0, 3).map(day => day.usedGpuHours)).toEqual([157, 184, 211]);
    expect(usage.usedGpuHours).toBe(usage.days.reduce((total, day) => total + day.usedGpuHours, 0));
    expect(usage.idleGpuHours).toBe(usage.reservedGpuHours - usage.usedGpuHours);
    expect(previewUsage([RESERVATION], NOW)).toEqual(usage);
  });

  it("shows no hours beyond the reservation, since nothing reports usage past it yet", () => {
    const oneGpuForFiveDays = { ...RESERVATION, gpuCount: 1, startsAt: "2026-12-14T00:00:00.000Z" };

    expect(previewUsage([oneGpuForFiveDays], NOW).beyondGpuHours).toBe(0);
    expect(previewUsage([RESERVATION], NOW).beyondGpuHours).toBe(0);
  });

  it("counts nothing before a term starts or from the midnight after its last day", () => {
    const starting = { ...RESERVATION, id: "reservation-2", startsAt: "2026-12-17T00:00:00.000Z" };
    const ended = { ...RESERVATION, id: "reservation-3", startsAt: "2026-01-01T00:00:00.000Z", endsAt: "2026-11-19T00:00:00.000Z" };

    expect(previewUsage([starting], NOW).days.map(day => day.reservedGpuHours)).toEqual([...Array(PREVIEW_DAYS - 2).fill(0), 384, 384]);
    expect(previewUsage([ended], NOW).days.map(day => day.reservedGpuHours)).toEqual([384, ...Array(PREVIEW_DAYS - 1).fill(0)]);
    expect(previewUsage([{ ...RESERVATION, startsAt: "2027-01-01T00:00:00.000Z" }], NOW)).toMatchObject({
      reservedGpuHours: 0,
      usedGpuHours: 0,
      beyondGpuHours: 0
    });
  });

  it("counts the day a term starts on even when it starts after midnight, so the tiles agree with the reserved line", () => {
    const startedThisAfternoon = { ...RESERVATION, id: "reservation-2", startsAt: "2026-12-18T09:00:00.000Z" };

    const usage = previewUsage([startedThisAfternoon], NOW);

    expect(usage.days.map(day => day.reservedGpuHours)).toEqual([...Array(PREVIEW_DAYS - 1).fill(0), 384]);
    expect(usage.reservedGpuHours).toBe(usage.reservedGpuHoursPerDay);
  });

  it("adds up the reservations of one provider and keeps each provider's share of its reserved hours", () => {
    const sameProvider = { ...RESERVATION, id: "reservation-2", gpuCount: 8 };
    const otherProvider = { ...RESERVATION, id: "reservation-3", providerAddress: "akash1other", gpuModel: "A100", gpuCount: 8 };

    const usage = previewUsage([RESERVATION, sameProvider, otherProvider], NOW);

    expect(usage.reservedGpuHoursPerDay).toBe(768);
    expect(usage.providers.map(({ providerAddress, gpuModel, gpuCount }) => ({ providerAddress, gpuModel, gpuCount }))).toEqual([
      { providerAddress: "akash1provider", gpuModel: "H100", gpuCount: 24 },
      { providerAddress: "akash1other", gpuModel: "A100", gpuCount: 8 }
    ]);
    const [first, second] = usage.providers;
    expect(first.usedGpuHours + second.usedGpuHours).toBe(usage.usedGpuHours);
    expect(second.share).toBeCloseTo(second.usedGpuHours / (8 * 24 * PREVIEW_DAYS));
    expect(previewUsage([{ ...RESERVATION, startsAt: "2027-01-01T00:00:00.000Z" }], NOW).providers[0].share).toBe(0);
  });

  it("keeps one row per GPU model when one provider holds reservations of two models", () => {
    const otherModel = { ...RESERVATION, id: "reservation-2", gpuModel: "A100", gpuCount: 8 };

    const usage = previewUsage([{ ...RESERVATION, gpuCount: 8 }, otherModel], NOW);

    expect(usage.providers.map(({ providerAddress, gpuModel, gpuCount }) => ({ providerAddress, gpuModel, gpuCount }))).toEqual([
      { providerAddress: "akash1provider", gpuModel: "H100", gpuCount: 8 },
      { providerAddress: "akash1provider", gpuModel: "A100", gpuCount: 8 }
    ]);
  });
});

describe(previewAlerts.name, () => {
  it("triggers the idle alert on a day with a full GPU-day idle, whatever the 30-day average, and the overage alert on any hour beyond", () => {
    const usage = previewUsage([RESERVATION], NOW);
    const oneGpuDays = (used: number[]) => ({
      ...usage,
      days: used.map((usedGpuHours, index) => ({ day: `day-${index}`, usedGpuHours, reservedGpuHours: 24 }))
    });
    const mostlyIdleEveryDay = oneGpuDays(Array(PREVIEW_DAYS).fill(11));
    const busyButOneIdleDay = oneGpuDays([0, ...Array(PREVIEW_DAYS - 1).fill(20)]);
    const oneHourShortOfADay = oneGpuDays([1, ...Array(PREVIEW_DAYS - 1).fill(20)]);

    expect(statusOf(previewAlerts([RESERVATION], mostlyIdleEveryDay, NOW), "idle")).toBe("OK");
    expect(statusOf(previewAlerts([RESERVATION], busyButOneIdleDay, NOW), "idle")).toBe("TRIGGERED");
    expect(statusOf(previewAlerts([RESERVATION], oneHourShortOfADay, NOW), "idle")).toBe("OK");
    expect(statusOf(previewAlerts([RESERVATION], { ...usage, beyondGpuHours: 1 }, NOW), "beyond")).toBe("TRIGGERED");
    expect(statusOf(previewAlerts([RESERVATION], { ...usage, beyondGpuHours: 0 }, NOW), "beyond")).toBe("OK");
  });

  it("names each alert and when it fires", () => {
    const alerts = previewAlerts([RESERVATION], previewUsage([RESERVATION], NOW), NOW);

    expect(alerts.map(({ name, when }) => ({ name, when }))).toEqual([
      { name: "Idle GPUs", when: "A reserved GPU sits idle for 24 hours" },
      { name: "Usage beyond reservation", when: "Anything runs past your reserved GPUs" },
      { name: "Reservation ending", when: "60 days before Dec 31, 2027" }
    ]);
  });

  it("triggers the ending alert from 60 days before the soonest last day, the date its label names", () => {
    const usage = previewUsage([RESERVATION], NOW);
    const lastDayIn60Days = { ...RESERVATION, endsAt: "2027-02-16T00:00:00.000Z" };
    const lastDayIn61Days = { ...RESERVATION, endsAt: "2027-02-17T00:00:00.000Z" };
    const atMidnight = new Date("2026-12-18T00:00:00.000Z");

    expect(statusOf(previewAlerts([RESERVATION, lastDayIn60Days], usage, atMidnight), "ending")).toBe("TRIGGERED");
    expect(statusOf(previewAlerts([lastDayIn61Days, RESERVATION], usage, atMidnight), "ending")).toBe("OK");
    expect(statusOf(previewAlerts([lastDayIn61Days], usage, new Date("2026-12-18T23:59:59.999Z")), "ending")).toBe("OK");
    expect(statusOf(previewAlerts([], usage, atMidnight), "ending")).toBe("OK");
  });

  it("names the soonest last day in the ending alert, or the term when there is none", () => {
    const usage = previewUsage([RESERVATION], NOW);
    const endingSooner = { ...RESERVATION, id: "reservation-2", endsAt: "2027-06-30T00:00:00.000Z" };

    expect(previewAlerts([RESERVATION, endingSooner], usage, NOW).find(alert => alert.id === "ending")?.when).toBe("60 days before Jun 30, 2027");
    expect(previewAlerts([], usage, NOW).find(alert => alert.id === "ending")?.when).toBe("60 days before the term ends");
  });

  function statusOf(alerts: ReturnType<typeof previewAlerts>, id: string) {
    return alerts.find(alert => alert.id === id)?.status;
  }
});

describe(useReservationUsagePreview.name, () => {
  it("hands back the previewed usage, marked as a preview", () => {
    const { result } = renderHook(() => useReservationUsagePreview([RESERVATION], NOW));

    expect(result.current).toEqual({ data: previewUsage([RESERVATION], NOW), isPreview: true });
  });
});

describe(useReservationAlertsPreview.name, () => {
  it("hands back the previewed alerts, marked as a preview", () => {
    const usage = previewUsage([RESERVATION], NOW);
    const { result } = renderHook(() => useReservationAlertsPreview([RESERVATION], usage, NOW));

    expect(result.current).toEqual({ data: previewAlerts([RESERVATION], usage, NOW), isPreview: true });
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
