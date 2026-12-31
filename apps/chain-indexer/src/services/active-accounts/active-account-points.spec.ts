import { describe, expect, it } from "vitest";

import { MAX_POINTS } from "@src/lib/shown-days/shown-days";
import { toActiveAccountPoints } from "@src/services/active-accounts/active-account-points";

describe(toActiveAccountPoints.name, () => {
  it("shows the requested number of days, up to the last one counted", () => {
    const points = toActiveAccountPoints(countsFrom("2026-10-01", 10), 3);

    expect(points.map(({ day, firstSeen }) => [day, firstSeen])).toEqual([
      ["2026-10-08", 1],
      ["2026-10-09", 1],
      ["2026-10-10", 1]
    ]);
  });

  it("starts with the first day counted when asked for more", () => {
    const points = toActiveAccountPoints(countsFrom("2026-10-01", 2), 365);

    expect(points).toEqual([
      { day: "2026-10-01", daily: 1, weekly: 2, monthly: 3, firstSeen: 1 },
      { day: "2026-10-02", daily: 1, weekly: 2, monthly: 3, firstSeen: 1 }
    ]);
  });

  it("adds the new accounts of the days it leaves out to the next point", () => {
    const points = toActiveAccountPoints(countsFrom("2021-03-08", MAX_POINTS * 2), 10_000);

    expect(points).toHaveLength(MAX_POINTS);
    expect(points[points.length - 1]).toEqual({ day: "2023-03-09", daily: 1, weekly: 2, monthly: 3, firstSeen: 2 });
    expect(points.reduce((sum, { firstSeen }) => sum + firstSeen, 0)).toBe(MAX_POINTS * 2);
  });

  it("skips a day without blocks", () => {
    const [first, , third] = countsFrom("2026-10-01", 3);

    expect(toActiveAccountPoints([first, third], 3).map(({ day }) => day)).toEqual(["2026-10-01", "2026-10-03"]);
  });

  it("has nothing to show before a day is counted", () => {
    expect(toActiveAccountPoints([], 30)).toEqual([]);
  });

  function countsFrom(first: string, length: number) {
    return Array.from({ length }, (_, index) => ({
      day: new Date(Date.parse(first) + index * 86_400_000).toISOString().slice(0, 10),
      daily: 1,
      weekly: 2,
      monthly: 3,
      firstSeen: 1
    }));
  }
});
