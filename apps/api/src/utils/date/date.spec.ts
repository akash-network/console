import { describe, expect, it } from "bun:test";

import { getPrettyTime, getTodayUTC, isSupportedTimeZone, toIanaTimeZone, toUTC } from "./date";

describe("date helpers", () => {
  describe("getTodayUTC", () => {
    it("should return the current date in UTC with the time set to 00:00:00", () => {
      const currentDate = new Date();
      const expected = new Date(Date.UTC(currentDate.getUTCFullYear(), currentDate.getUTCMonth(), currentDate.getUTCDate(), 0, 0, 0, 0));

      expect(getTodayUTC()).toEqual(expected);
    });
  });

  describe("toUTC", () => {
    it("should return the date in UTC", () => {
      const date = new Date();
      const expected = new Date(
        Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds())
      );

      expect(toUTC(date)).toEqual(expected);
    });
  });

  describe("getPrettyTime", () => {
    it("should return the time in milliseconds", () => {
      expect(getPrettyTime(5)).toBe("5ms");
    });

    it("should return the time in seconds", () => {
      expect(getPrettyTime(500)).toBe("500ms");
      expect(getPrettyTime(5000)).toBe("5s");
    });

    it("should return the time in minutes and seconds", () => {
      expect(getPrettyTime(60 * 1000)).toBe("1m 0s");
      expect(getPrettyTime(60 * 1000 + 400)).toBe("1m 0s");
      expect(getPrettyTime(60 * 1000 + 1400)).toBe("1m 1s");
    });

    it("should return the time in hours and minutes", () => {
      expect(getPrettyTime(60 * 60 * 1000)).toBe("1h 0m");
      expect(getPrettyTime(60 * 60 * 1000 + 60 * 1000)).toBe("1h 1m");
      expect(getPrettyTime(60 * 60 * 1000 + 60 * 1000 + 500)).toBe("1h 1m");
    });
  });

  describe("isSupportedTimeZone", () => {
    it.each(["America/New_York", "UTC", "Etc/UTC", "Asia/Kolkata", "Europe/Kyiv", "US/Eastern"])("accepts %s", timeZone => {
      expect(isSupportedTimeZone(timeZone)).toBe(true);
    });

    it.each(["Invalid/Timezone", ""])("rejects %j", timeZone => {
      expect(isSupportedTimeZone(timeZone)).toBe(false);
    });
  });

  describe("toIanaTimeZone", () => {
    it.each([
      ["Europe/Paris", "Europe/Paris"],
      ["Etc/GMT+5", "Etc/GMT+5"],
      ["Etc/UTC", "UTC"],
      ["GMT", "UTC"],
      ["europe/paris", "Europe/Paris"],
      ["Asia/Kolkata", "Asia/Kolkata"],
      ["Asia/Calcutta", "Asia/Calcutta"],
      ["Europe/Kyiv", "Europe/Kyiv"],
      ["US/Eastern", "US/Eastern"]
    ])("names %s as %s", (timeZone, ianaTimeZone) => {
      expect(toIanaTimeZone(timeZone)).toBe(ianaTimeZone);
    });

    it.each(["+05:00", "-0300", "Mars/Olympus", ""])("names no zone for %j", timeZone => {
      expect(toIanaTimeZone(timeZone)).toBeUndefined();
    });
  });
});
