import { describe, expect, it } from "vitest";

import { daysOverdue, describeHardware, formatCents, formatDay, invoiceBadge, timeLeft } from "./reservationFormat";

describe("reservationFormat", () => {
  describe(formatCents.name, () => {
    it("drops the cents on a round amount and keeps them otherwise", () => {
      expect(formatCents(2_430_000)).toBe("$24,300");
      expect(formatCents(1_186_656)).toBe("$11,866.56");
      expect(formatCents(5)).toBe("$0.05");
    });
  });

  describe(formatDay.name, () => {
    it("reads the calendar day in UTC, whatever the viewer's zone", () => {
      expect(formatDay("2027-12-31T00:00:00.000Z")).toBe("Dec 31, 2027");
      expect(formatDay("2027-01-01T23:59:00.000Z")).toBe("Jan 1, 2027");
    });
  });

  describe(daysOverdue.name, () => {
    it("counts whole days past the due date of an unpaid invoice", () => {
      expect(daysOverdue({ status: "open", dueDate: "2026-12-01T00:00:00.000Z" }, NOW)).toBe(17);
      expect(daysOverdue({ status: "open", dueDate: "2026-12-17T12:00:01.000Z" }, NOW)).toBe(0);
      expect(daysOverdue({ status: "open", dueDate: "2026-12-17T12:00:00.000Z" }, NOW)).toBe(1);
    });

    it("is zero before the due date, without one, and once paid", () => {
      expect(daysOverdue({ status: "open", dueDate: "2027-01-10T00:00:00.000Z" }, NOW)).toBe(0);
      expect(daysOverdue({ status: "open", dueDate: null }, NOW)).toBe(0);
      expect(daysOverdue({ status: "paid", dueDate: "2026-11-01T00:00:00.000Z" }, NOW)).toBe(0);
    });
  });

  describe(invoiceBadge.name, () => {
    it("names each state of an invoice", () => {
      expect(invoiceBadge({ status: "paid", dueDate: null, prepaid: true }, NOW)).toEqual({ label: "Prepaid", variant: "secondary" });
      expect(invoiceBadge({ status: "paid", dueDate: "2026-11-01T00:00:00.000Z", prepaid: false }, NOW)).toEqual({ label: "Paid", variant: "success" });
      expect(invoiceBadge({ status: "uncollectible", dueDate: null, prepaid: false }, NOW)).toEqual({ label: "Uncollectible", variant: "destructive" });
      expect(invoiceBadge({ status: "open", dueDate: "2027-01-17T00:00:00.000Z", prepaid: false }, NOW)).toEqual({ label: "Due", variant: "outline" });
    });

    it("says how many days an unpaid invoice is overdue", () => {
      expect(invoiceBadge({ status: "open", dueDate: "2026-12-17T00:00:00.000Z", prepaid: false }, NOW)).toEqual({
        label: "1 day overdue",
        variant: "destructive"
      });
      expect(invoiceBadge({ status: "open", dueDate: "2026-12-01T00:00:00.000Z", prepaid: false }, NOW)).toEqual({
        label: "17 days overdue",
        variant: "destructive"
      });
    });
  });

  describe(timeLeft.name, () => {
    it("counts whole months left in the term", () => {
      expect(timeLeft("2027-12-18T12:00:00.000Z", NOW)).toBe("12 months");
      expect(timeLeft("2027-12-17T12:00:00.000Z", NOW)).toBe("11 months");
      expect(timeLeft("2027-01-18T12:00:00.000Z", NOW)).toBe("1 month");
    });

    it("counts days in the last month, and says when the term is over", () => {
      expect(timeLeft("2027-01-10T12:00:00.000Z", NOW)).toBe("23 days");
      expect(timeLeft("2026-12-19T00:00:00.000Z", NOW)).toBe("1 day");
      expect(timeLeft("2026-12-18T12:00:00.000Z", NOW)).toBe("Ended");
      expect(timeLeft("2026-01-01T00:00:00.000Z", NOW)).toBe("Ended");
    });
  });

  describe(describeHardware.name, () => {
    it("reads as count and model", () => {
      expect(describeHardware({ gpuCount: 16, gpuModel: "H100" })).toBe("16× H100");
    });
  });
});

const NOW = new Date("2026-12-18T12:00:00.000Z");
