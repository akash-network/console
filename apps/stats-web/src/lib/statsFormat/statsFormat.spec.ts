import { describe, expect, it } from "vitest";

import {
  EMPTY_VALUE,
  formatAddress,
  formatAgo,
  formatAkt,
  formatAktChange,
  formatAxisAmount,
  formatBytes,
  formatCompact,
  formatCountTick,
  formatDateTime,
  formatDelta,
  formatDuration,
  formatHash,
  formatLongDate,
  formatMonth,
  formatNumber,
  formatPercent,
  formatShare,
  formatShortDate,
  formatTokenPrice,
  formatUsd,
  formatUsdAmount,
  formatUsdPrice,
  formatUsdValue
} from "./statsFormat";

describe("statsFormat", () => {
  describe(formatNumber.name, () => {
    it("groups thousands and rounds", () => {
      expect(formatNumber(1234567.6)).toBe("1,234,568");
    });

    it("shows a dash without a value", () => {
      expect(formatNumber(undefined)).toBe(EMPTY_VALUE);
    });
  });

  describe(formatCountTick.name, () => {
    it("keeps a decimal only for a tick between two counts", () => {
      expect([formatCountTick(4), formatCountTick(13 / 3), formatCountTick(1200)]).toEqual(["4", "4.3", "1,200"]);
    });
  });

  describe(formatCompact.name, () => {
    it.each([
      [9999, "9,999"],
      [10000, "10.0K"],
      [12840, "12.8K"],
      [999_949, "999.9K"],
      [999_950, "1.00M"],
      [1_000_000, "1.00M"],
      [999_994_999, "999.99M"],
      [999_995_000, "1.00B"],
      [19_640_000, "19.64M"],
      [1_000_000_000, "1.00B"],
      [-25_000, "-25.0K"],
      [-999_950, "-1.00M"],
      [-2_500_000, "-2.50M"],
      [-3_000_000_000, "-3.00B"]
    ])("formats %d as %s", (value, expected) => {
      expect(formatCompact(value)).toBe(expected);
    });

    it("shows a dash without a value", () => {
      expect(formatCompact(undefined)).toBe(EMPTY_VALUE);
    });
  });

  describe(formatUsd.name, () => {
    it("prints whole dollars", () => {
      expect(formatUsd(46180.4)).toBe("$46,180");
    });

    it("prints compact dollars", () => {
      expect(formatUsd(19_640_000, { compact: true })).toBe("$19.64M");
    });

    it("shows a dash without a value", () => {
      expect(formatUsd(undefined)).toBe(EMPTY_VALUE);
    });
  });

  describe(formatUsdPrice.name, () => {
    it("prints cents", () => {
      expect(formatUsdPrice(2.4)).toBe("$2.40");
    });

    it("shows a dash without a value", () => {
      expect(formatUsdPrice(undefined)).toBe(EMPTY_VALUE);
    });
  });

  describe(formatBytes.name, () => {
    it.each([
      [418e9, "418 GB"],
      [51.2e12, "51.2 TB"],
      [2.61e15, "2.61 PB"],
      [100e12, "100 TB"],
      [10e9, "10.0 GB"]
    ])("formats %d bytes as %s", (value, expected) => {
      expect(formatBytes(value)).toBe(expected);
    });

    it("shows a dash without a value", () => {
      expect(formatBytes(undefined)).toBe(EMPTY_VALUE);
    });
  });

  describe(formatPercent.name, () => {
    it("prints one decimal", () => {
      expect(formatPercent(14.25)).toBe("14.3%");
    });

    it("signs a positive value when asked", () => {
      expect(formatPercent(3.21, { signed: true })).toBe("+3.2%");
    });

    it("does not sign zero", () => {
      expect(formatPercent(0, { signed: true })).toBe("0.0%");
    });

    it("keeps the minus of a negative value", () => {
      expect(formatPercent(-1.5, { signed: true })).toBe("-1.5%");
    });

    it("shows a dash without a value", () => {
      expect(formatPercent(undefined)).toBe(EMPTY_VALUE);
    });
  });

  describe(formatDelta.name, () => {
    it("points up for growth", () => {
      expect(formatDelta(16, "30D")).toBe("↗ +16.0% · 30D");
    });

    it("points up when flat", () => {
      expect(formatDelta(0, "7D")).toBe("↗ +0.0% · 7D");
    });

    it("points down for a decline", () => {
      expect(formatDelta(-4.25, "90D")).toBe("↘ -4.3% · 90D");
    });
  });

  describe("dates", () => {
    const time = Date.UTC(2026, 9, 26, 23, 30);

    it("prints a short utc date", () => {
      expect(formatShortDate(time)).toBe("Oct 26");
    });

    it("prints a long utc date", () => {
      expect(formatLongDate(time)).toBe("Oct 26, 2026");
    });
  });

  describe(formatAgo.name, () => {
    const now = Date.UTC(2026, 10, 9, 12);

    it.each([
      [0, "1s ago"],
      [59_000, "59s ago"],
      [60_000, "1m ago"],
      [3_599_000, "59m ago"],
      [3_600_000, "1h ago"],
      [86_399_000, "23h ago"],
      [86_400_000, "1d ago"],
      [3 * 86_400_000, "3d ago"]
    ])("prints %dms ago as %s", (elapsed, expected) => {
      expect(formatAgo(now - elapsed, now)).toBe(expected);
    });

    it("never prints a future time", () => {
      expect(formatAgo(now + 5000, now)).toBe("1s ago");
    });
  });

  describe(formatDuration.name, () => {
    it.each([
      [0, "0s"],
      [0.4, "0s"],
      [59, "59s"],
      [59.6, "1m"],
      [60, "1m"],
      [144, "2m 24s"],
      [3599, "59m 59s"],
      [3600, "1h"],
      [3659, "1h"],
      [5400, "1h 30m"],
      [86_399, "23h 59m"],
      [86_400, "1d"],
      [89_999, "1d"],
      [93_600, "1d 2h"]
    ])("prints %d seconds as %s", (seconds, expected) => {
      expect(formatDuration(seconds)).toBe(expected);
    });

    it("never prints a negative duration", () => {
      expect(formatDuration(-5)).toBe("0s");
    });

    it.each([undefined, null])("shows a dash for %s", seconds => {
      expect(formatDuration(seconds)).toBe(EMPTY_VALUE);
    });
  });

  describe(formatAkt.name, () => {
    it.each([
      ["0", "0 AKT"],
      ["1", "0.000001 AKT"],
      ["-250000", "-0.25 AKT"],
      ["1234567", "1.23 AKT"],
      ["9999000000", "9,999 AKT"],
      ["10000000000", "10.0K AKT"],
      [-8_210_000_000_000, "-8.21M AKT"]
    ])("formats %s uakt as %s", (uakt, expected) => {
      expect(formatAkt(uakt)).toBe(expected);
    });
  });

  describe(formatAktChange.name, () => {
    it("puts a sign on what came and what went, but not on nothing", () => {
      expect([formatAktChange("5000000"), formatAktChange(-5_000_000), formatAktChange(0)]).toEqual(["+5 AKT", "-5 AKT", "0 AKT"]);
    });
  });

  describe(formatMonth.name, () => {
    it("gives the month and year in UTC", () => {
      expect(formatMonth(Date.UTC(2026, 9, 1))).toBe("Oct 2026");
    });
  });

  describe(formatAxisAmount.name, () => {
    it("keeps small ticks apart and shortens large ones", () => {
      expect(formatAxisAmount(0.012345)).toBe("0.0123");
      expect(formatAxisAmount(99.94)).toBe("99.9");
      expect(formatAxisAmount(100)).toBe("100");
      expect(formatAxisAmount(-2_381_673)).toBe("-2.38M");
    });
  });

  describe(formatShare.name, () => {
    it("turns a share into a percentage and an unknown one into a dash", () => {
      expect(formatShare(0.2539)).toBe("25.39%");
      expect(formatShare(0)).toBe("0.00%");
      expect(formatShare(undefined)).toBe("—");
    });

    it("does not round a small share down to nothing", () => {
      expect(formatShare(0.0001)).toBe("0.01%");
      expect(formatShare(0.00009)).toBe("< 0.01%");
    });
  });

  describe(formatUsdAmount.name, () => {
    it("keeps the cents", () => {
      expect(formatUsdAmount(1234.5)).toBe("$1,234.50");
      expect(formatUsdAmount(0.01)).toBe("$0.01");
      expect(formatUsdAmount(0.004)).toBe("< $0.01");
      expect(formatUsdAmount(0)).toBe("$0.00");
      expect(formatUsdAmount(undefined)).toBe("—");
    });
  });

  describe(formatUsdValue.name, () => {
    it("shortens large values and keeps the cents of small ones", () => {
      expect(formatUsdValue(10_000)).toBe("$10.0K");
      expect(formatUsdValue(9_999.5)).toBe("$9,999.50");
      expect(formatUsdValue(0)).toBe("$0.00");
      expect(formatUsdValue(undefined)).toBe("—");
    });
  });

  describe(formatTokenPrice.name, () => {
    it.each([
      [4.567, "$4.57"],
      [1, "$1.00"],
      [0.35656626, "$0.3566"],
      [0.0017764495, "$0.001776"],
      [undefined, "—"]
    ])("shows a price of %s as %s", (price, expected) => {
      expect(formatTokenPrice(price)).toBe(expected);
    });
  });

  describe(formatDateTime.name, () => {
    it("shows the date and time in UTC", () => {
      expect(formatDateTime(Date.UTC(2026, 11, 7, 4, 5, 59))).toBe("Dec 7, 2026, 04:05 UTC");
    });
  });

  describe(formatAddress.name, () => {
    it("keeps enough of both ends to recognize an address", () => {
      expect(formatAddress("akash1gp957czryfgyvxwn3tfnyy2f0t9g2p4pgkqfnw")).toBe("akash1gp957c…gkqfnw");
    });

    it("leaves a text alone that is no longer than a shortened address", () => {
      expect(formatAddress("not an address")).toBe("not an address");
      expect(formatAddress("a".repeat(19))).toBe("a".repeat(19));
      expect(formatAddress("a".repeat(20))).toBe(`${"a".repeat(12)}…${"a".repeat(6)}`);
    });
  });

  describe(formatHash.name, () => {
    it("keeps the first six and last four characters", () => {
      expect(formatHash("ABCDEF0123456789")).toBe("ABCDEF…6789");
    });
  });
});
