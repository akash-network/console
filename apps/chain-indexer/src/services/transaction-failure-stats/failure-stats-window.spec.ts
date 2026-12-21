import { describe, expect, it } from "vitest";

import { resolveFailureStatsWindow } from "@src/services/transaction-failure-stats/failure-stats-window";

const NOW = new Date("2026-12-21T12:00:00.000Z");

describe(resolveFailureStatsWindow.name, () => {
  it("defaults to the 7 days before now", () => {
    expect(resolveFailureStatsWindow({}, NOW)).toEqual({ from: new Date("2026-12-14T12:00:00.000Z"), to: NOW });
  });

  it("counts the default 7 days back from a given end and runs a given start to now", () => {
    expect(resolveFailureStatsWindow({ to: "2026-12-10T00:00:00Z" }, NOW)).toEqual({
      from: new Date("2026-12-03T00:00:00.000Z"),
      to: new Date("2026-12-10T00:00:00.000Z")
    });
    expect(resolveFailureStatsWindow({ from: "2026-12-20T00:00:00Z" }, NOW)).toEqual({ from: new Date("2026-12-20T00:00:00.000Z"), to: NOW });
  });

  it("accepts a window of exactly 31 days", () => {
    expect(resolveFailureStatsWindow({ from: "2026-11-01T00:00:00Z", to: "2026-12-02T00:00:00Z" }, NOW)).toEqual({
      from: new Date("2026-11-01T00:00:00.000Z"),
      to: new Date("2026-12-02T00:00:00.000Z")
    });
  });

  it("rejects a window longer than 31 days", () => {
    expect(() => resolveFailureStatsWindow({ from: "2026-11-01T00:00:00Z", to: "2026-12-02T00:00:00.001Z" }, NOW)).toThrow(
      expect.objectContaining({ status: 400, message: "The window spans at most 31 days" })
    );
  });

  it("rejects a window that ends at or before its start", () => {
    expect(() => resolveFailureStatsWindow({ from: "2026-12-02T00:00:00Z", to: "2026-12-02T00:00:00Z" }, NOW)).toThrow(
      expect.objectContaining({ status: 400, message: "`from` must be before `to`" })
    );
    expect(() => resolveFailureStatsWindow({ from: "2026-12-22T00:00:00Z" }, NOW)).toThrow(expect.objectContaining({ status: 400 }));
  });
});
