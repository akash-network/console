import { describe, expect, it } from "vitest";

import { historyDaysOf, toHistorySeries } from "./powerHistory";

describe(historyDaysOf.name, () => {
  it("asks for the days of a range, and for more than there are when it is the whole history", () => {
    expect([historyDaysOf("30D"), historyDaysOf("1Y"), historyDaysOf("ALL")]).toEqual([30, 365, 10_000]);
  });
});

describe(toHistorySeries.name, () => {
  it("places each day's value in time and leaves out the days without one", () => {
    const points = [
      { day: "2026-12-20", share: 0.5 },
      { day: "2026-12-21", share: null },
      { day: "2026-12-22", share: 0 }
    ];

    expect(toHistorySeries(points, ({ share }) => share)).toEqual([
      { time: Date.UTC(2026, 11, 20), value: 0.5 },
      { time: Date.UTC(2026, 11, 22), value: 0 }
    ]);
  });
});
