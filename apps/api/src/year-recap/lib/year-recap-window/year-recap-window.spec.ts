import { describe, expect, it } from "vitest";

import { yearRecapWindow } from "./year-recap-window";

describe(yearRecapWindow.name, () => {
  it("covers the year from January 1 up to, but not including, December 1 in UTC", () => {
    expect(yearRecapWindow(2026)).toEqual({ year: 2026, from: new Date("2026-01-01T00:00:00.000Z"), to: new Date("2026-12-01T00:00:00.000Z") });
  });
});
