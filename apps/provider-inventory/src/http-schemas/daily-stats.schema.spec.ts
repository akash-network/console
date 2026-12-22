import { describe, expect, it } from "vitest";

import { GpuDailyStatsRequestSchema, ProviderDailyStatsRequestSchema } from "./daily-stats.schema";

describe("daily stats request schemas", () => {
  describe("ProviderDailyStatsRequestSchema", () => {
    it("accepts a window with no options", () => {
      expect(ProviderDailyStatsRequestSchema.parse({ from: "2026-01-01", to: "2026-01-31" })).toEqual({ from: "2026-01-01", to: "2026-01-31" });
    });

    it("reads the grace period as a number of minutes", () => {
      const request = ProviderDailyStatsRequestSchema.parse({ from: "2026-01-01", to: "2026-01-01", dayEndGraceMinutes: "180" });

      expect(request.dayEndGraceMinutes).toBe(180);
    });

    it("accepts a grace period of a whole day and no grace at all", () => {
      expect(ProviderDailyStatsRequestSchema.parse({ from: "2026-01-01", to: "2026-01-01", dayEndGraceMinutes: "1440" }).dayEndGraceMinutes).toBe(1440);
      expect(ProviderDailyStatsRequestSchema.parse({ from: "2026-01-01", to: "2026-01-01", dayEndGraceMinutes: "0" }).dayEndGraceMinutes).toBe(0);
    });

    it("reads an empty grace period as no grace period", () => {
      const request = ProviderDailyStatsRequestSchema.parse({ from: "2026-01-01", to: "2026-01-01", dayEndGraceMinutes: "" });

      expect(request.dayEndGraceMinutes).toBeUndefined();
    });

    it.each(["1441", "-1", "1.5", "soon"])("rejects a grace period of %s minutes", dayEndGraceMinutes => {
      expect(ProviderDailyStatsRequestSchema.safeParse({ from: "2026-01-01", to: "2026-01-01", dayEndGraceMinutes }).success).toBe(false);
    });

    it.each([
      ["true", true],
      ["false", false]
    ])("reads gpuProvidersOnly=%s as %s", (gpuProvidersOnly, expected) => {
      const request = ProviderDailyStatsRequestSchema.parse({ from: "2026-01-01", to: "2026-01-01", gpuProvidersOnly });

      expect(request.gpuProvidersOnly).toBe(expected);
    });

    it("rejects a gpuProvidersOnly that is not true or false", () => {
      expect(ProviderDailyStatsRequestSchema.safeParse({ from: "2026-01-01", to: "2026-01-01", gpuProvidersOnly: "yes" }).success).toBe(false);
    });

    it("accepts a single day", () => {
      expect(ProviderDailyStatsRequestSchema.safeParse({ from: "2026-01-01", to: "2026-01-01" }).success).toBe(true);
    });

    it("accepts a window of 400 days", () => {
      expect(ProviderDailyStatsRequestSchema.safeParse({ from: "2026-01-01", to: "2027-02-04" }).success).toBe(true);
    });

    it("rejects a window longer than 400 days", () => {
      const result = ProviderDailyStatsRequestSchema.safeParse({ from: "2026-01-01", to: "2027-02-05" });

      expect(result.error?.issues).toEqual([
        expect.objectContaining({ path: ["to"], message: "from must not be after to, and the window cannot exceed 400 days" })
      ]);
    });

    it("rejects a window that ends before it starts", () => {
      const result = ProviderDailyStatsRequestSchema.safeParse({ from: "2026-01-02", to: "2026-01-01" });

      expect(result.error?.issues).toEqual([
        expect.objectContaining({ path: ["to"], message: "from must not be after to, and the window cannot exceed 400 days" })
      ]);
    });

    it.each([{ to: "2026-01-01" }, { from: "2026-01-01" }, { from: "01/01/2026", to: "2026-01-02" }, { from: "2026-01-01", to: "2026-02-30" }])(
      "rejects the window %o",
      query => {
        expect(ProviderDailyStatsRequestSchema.safeParse(query).success).toBe(false);
      }
    );
  });

  describe("GpuDailyStatsRequestSchema", () => {
    it("accepts a window filtered on a vendor and a model", () => {
      const request = GpuDailyStatsRequestSchema.parse({ from: "2026-01-01", to: "2026-01-31", vendor: "nvidia", model: "h100", dayEndGraceMinutes: "60" });

      expect(request).toEqual({ from: "2026-01-01", to: "2026-01-31", vendor: "nvidia", model: "h100", dayEndGraceMinutes: 60 });
    });

    it.each([{ vendor: "" }, { model: "" }])("rejects the empty filter %o", filter => {
      expect(GpuDailyStatsRequestSchema.safeParse({ from: "2026-01-01", to: "2026-01-31", ...filter }).success).toBe(false);
    });

    it("rejects a window longer than 400 days", () => {
      expect(GpuDailyStatsRequestSchema.safeParse({ from: "2026-01-01", to: "2027-02-05" }).success).toBe(false);
    });
  });
});
