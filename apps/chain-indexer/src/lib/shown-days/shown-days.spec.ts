import { describe, expect, it } from "vitest";

import { listShownDays, MAX_POINTS } from "@src/lib/shown-days/shown-days";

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
