import { describe, expect, it } from "vitest";

import { addDays, MAX_POINTS } from "@src/lib/shown-days/shown-days";
import { toDayPoints } from "@src/services/ibc-transfers/day-points";

describe(toDayPoints.name, () => {
  it("starts each day after the close of the one before it", () => {
    expect(toDayPoints(closedDays(4), 2)).toEqual([
      { day: "2026-01-03", dayCount: 1, fromHeight: 21 },
      { day: "2026-01-04", dayCount: 1, fromHeight: 31 }
    ]);
  });

  it("starts the first day of the chain before its first block", () => {
    expect(toDayPoints(closedDays(2), 30)).toEqual([
      { day: "2026-01-01", dayCount: 1, fromHeight: 0 },
      { day: "2026-01-02", dayCount: 1, fromHeight: 11 }
    ]);
  });

  it("folds a long period into points of several days without losing one", () => {
    const points = toDayPoints(closedDays(1_000), 10_000);

    expect(points.length).toBeLessThanOrEqual(MAX_POINTS);
    expect(points.reduce((sum, { dayCount }) => sum + dayCount, 0)).toBe(1_000);
    expect(points[points.length - 1]).toEqual({ day: addDays("2026-01-01", 999), dayCount: 3, fromHeight: 9_971 });
  });

  it("leaves out days the chain stood still", () => {
    const [first, , third] = closedDays(3);

    expect(toDayPoints([first, third], 3)).toEqual([
      { day: "2026-01-01", dayCount: 1, fromHeight: 0 },
      { day: "2026-01-03", dayCount: 1, fromHeight: 11 }
    ]);
  });

  it("has no points before a day is closed", () => {
    expect(toDayPoints([], 30)).toEqual([]);
  });

  function closedDays(count: number) {
    return Array.from({ length: count }, (_, index) => ({ day: addDays("2026-01-01", index), closeHeight: (index + 1) * 10 }));
  }
});
