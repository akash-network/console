import { describe, expect, it } from "vitest";

import { isUsableDay, toTimeWindow } from "./dayWindow";

describe(isUsableDay.name, () => {
  it.each(["1970-01-01", "2026-12-22", "9999-12-30"])("takes %s", day => {
    expect(isUsableDay(day)).toBe(true);
  });

  it.each(["", "0002-12-22", "1969-12-31", "9999-12-31", "275760-09-13", "2026-13-01", "2026-12-22T00:00", "x2026-12-22", "yesterday"])("refuses %j", day => {
    expect(isUsableDay(day)).toBe(false);
  });
});

describe(toTimeWindow.name, () => {
  it("covers the whole of the last day", () => {
    expect(toTimeWindow({ firstDay: "2026-12-01", lastDay: "2026-12-31" })).toEqual({ from: "2026-12-01T00:00:00.000Z", to: "2027-01-01T00:00:00.000Z" });
  });

  it("leaves open the end that is not set", () => {
    expect(toTimeWindow({})).toEqual({ from: undefined, to: undefined });
  });
});
