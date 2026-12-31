import { describe, expect, it } from "vitest";

import { addDays, MAX_POINTS } from "@src/lib/shown-days/shown-days";
import { toTransactionDayPoints } from "@src/services/transaction-stats/transaction-day-points";

describe(toTransactionDayPoints.name, () => {
  it("shows the requested number of days, up to the last one counted", () => {
    const points = toTransactionDayPoints(daysFrom("2026-10-01", 10), 2);

    expect(points).toEqual([
      { day: "2026-10-09", dayCount: 1, transactionCount: 10, failedCount: 1, gasUsed: 100, gasWanted: 200, fees: [{ denom: "uakt", amount: "5" }] },
      { day: "2026-10-10", dayCount: 1, transactionCount: 10, failedCount: 1, gasUsed: 100, gasWanted: 200, fees: [{ denom: "uakt", amount: "5" }] }
    ]);
  });

  it("starts with the first day counted when asked for more", () => {
    expect(toTransactionDayPoints(daysFrom("2026-10-01", 3), 365).map(({ day }) => day)).toEqual(["2026-10-01", "2026-10-02", "2026-10-03"]);
  });

  it("adds up the days of a long period between its points", () => {
    const points = toTransactionDayPoints(daysFrom("2021-03-08", MAX_POINTS * 2), 10_000);

    expect(points).toHaveLength(MAX_POINTS);
    expect(points[0]).toEqual({
      day: "2021-03-09",
      dayCount: 2,
      transactionCount: 20,
      failedCount: 2,
      gasUsed: 200,
      gasWanted: 400,
      fees: [{ denom: "uakt", amount: "10" }]
    });
    expect(points.reduce((sum, { transactionCount }) => sum + transactionCount, 0)).toBe(MAX_POINTS * 20);
  });

  it("keeps the fees of each denom apart, in alphabetical order", () => {
    const days = daysFrom("2021-03-08", MAX_POINTS * 2);
    days[0].fees = [{ denom: "uusdc", amount: "9007199254740993" }];
    days[1].fees = [
      { denom: "uakt", amount: "2" },
      { denom: "uact", amount: "3" },
      { denom: "uusdc", amount: "1" }
    ];

    expect(toTransactionDayPoints(days, 10_000)[0].fees).toEqual([
      { denom: "uact", amount: "3" },
      { denom: "uakt", amount: "2" },
      { denom: "uusdc", amount: "9007199254740994" }
    ]);
  });

  it("skips a day without blocks", () => {
    const [first, , third] = daysFrom("2026-10-01", 3);

    expect(toTransactionDayPoints([first, third], 3).map(({ day, dayCount }) => [day, dayCount])).toEqual([
      ["2026-10-01", 1],
      ["2026-10-03", 1]
    ]);
  });

  it("has nothing to show before a day is counted", () => {
    expect(toTransactionDayPoints([], 30)).toEqual([]);
  });

  function daysFrom(first: string, length: number) {
    return Array.from({ length }, (_, index) => ({
      day: addDays(first, index),
      transactionCount: 10,
      failedCount: 1,
      gasUsed: 100,
      gasWanted: 200,
      fees: [{ denom: "uakt", amount: "5" }]
    }));
  }
});
