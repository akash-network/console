import { describe, expect, it } from "vitest";

import { listShownDays, MAX_POINTS, toNetworkPoint, toPowerDays, toValidatorPoint } from "@src/services/validator-power-history/power-days";

describe(listShownDays.name, () => {
  it("lists every day of a short period", () => {
    expect(listShownDays("2026-02-27", "2026-03-02")).toEqual(["2026-02-27", "2026-02-28", "2026-03-01", "2026-03-02"]);
    expect(listShownDays("2026-03-02", "2026-03-02")).toEqual(["2026-03-02"]);
  });

  it("thins out a long period evenly and keeps the last day", () => {
    const days = listShownDays("2021-03-08", "2026-12-22");

    expect(days.length).toBeLessThanOrEqual(MAX_POINTS);
    expect(days.slice(-2)).toEqual(["2026-12-16", "2026-12-22"]);
    expect(days[0] >= "2021-03-08").toBe(true);
  });

  it("shows every day as long as they fit", () => {
    expect(listShownDays("2025-12-22", "2026-12-22")).toHaveLength(366);
    expect(listShownDays("2025-12-21", "2026-12-22")).toHaveLength(184);
  });
});

describe(toPowerDays.name, () => {
  it("carries a power forward until the day it changes, days that are not shown included", () => {
    const rows = [
      { hexAddress: "AA", day: "2026-12-01", power: 5 },
      { hexAddress: "BB", day: "2026-12-03", power: 7 },
      { hexAddress: "AA", day: "2026-12-04", power: 0 },
      { hexAddress: "AA", day: "2026-12-05", power: 9 }
    ];

    const days = toPowerDays(rows, ["2026-11-30", "2026-12-02", "2026-12-04"]);

    expect(days.map(({ day, powerByHexAddress }) => [day, Object.fromEntries(powerByHexAddress)])).toEqual([
      ["2026-11-30", {}],
      ["2026-12-02", { AA: 5 }],
      ["2026-12-04", { AA: 0, BB: 7 }]
    ]);
  });

  it("keeps the last known power on days after the last change", () => {
    const days = toPowerDays([{ hexAddress: "AA", day: "2026-12-01", power: 5 }], ["2026-12-01", "2026-12-02"]);

    expect(days.map(({ powerByHexAddress }) => powerByHexAddress.get("AA"))).toEqual([5, 5]);
  });
});

describe(toValidatorPoint.name, () => {
  it("gives a validator's power and its share of everyone's", () => {
    const day = powerDayOf([25, 75]);

    expect(toValidatorPoint(day, "V0")).toEqual({ day: "2026-12-01", power: 25, share: 0.25 });
    expect(toValidatorPoint(day, "unknown")).toEqual({ day: "2026-12-01", power: 0, share: 0 });
    expect(toValidatorPoint(powerDayOf([]), "V0")).toEqual({ day: "2026-12-01", power: 0, share: null });
  });
});

describe(toNetworkPoint.name, () => {
  it("measures how concentrated the power is, leaving out who is not in the active set", () => {
    expect(toNetworkPoint(powerDayOf([10, 0, 30, 5, 5, 20, 5, 5, 5, 5, 5, 3, 2]))).toEqual({
      day: "2026-12-01",
      power: 100,
      validators: 12,
      top1: 0.3,
      top5: 0.7,
      top10: 0.95,
      validatorsToHalt: 2
    });
  });

  it("needs exactly a third of the power to halt the chain", () => {
    expect(toNetworkPoint(powerDayOf([1, 1, 1])).validatorsToHalt).toBe(1);
    expect(toNetworkPoint(powerDayOf([1, 1, 1, 1])).validatorsToHalt).toBe(2);
  });

  it("is all zeros without an active set", () => {
    expect(toNetworkPoint(powerDayOf([0]))).toEqual({ day: "2026-12-01", power: 0, validators: 0, top1: 0, top5: 0, top10: 0, validatorsToHalt: 0 });
  });
});

function powerDayOf(powers: number[]) {
  return { day: "2026-12-01", powerByHexAddress: new Map(powers.map((power, index) => [`V${index}`, power])) };
}
