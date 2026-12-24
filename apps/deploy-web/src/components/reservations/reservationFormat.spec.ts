import { describe, expect, it } from "vitest";

import {
  daysOverdue,
  describeHardware,
  describeTerm,
  formatCents,
  formatDay,
  formatGpuCount,
  hasEnded,
  hasStarted,
  invoiceBadge,
  reservedProviderName,
  termEnd,
  timeLeft
} from "./reservationFormat";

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
      expect(timeLeft("2027-01-10T00:00:00.000Z", NOW)).toBe("24 days");
      expect(timeLeft("2026-12-19T00:00:00.000Z", NOW)).toBe("2 days");
      expect(timeLeft("2026-12-17T00:00:00.000Z", NOW)).toBe("Ended");
      expect(timeLeft("2026-01-01T00:00:00.000Z", NOW)).toBe("Ended");
    });

    it("keeps the last day of the term inside it, and ends at the midnight UTC after", () => {
      expect(timeLeft("2026-12-18T00:00:00.000Z", NOW)).toBe("1 day");
      expect(timeLeft("2026-12-18T00:00:00.000Z", new Date("2026-12-18T23:59:59.999Z"))).toBe("1 day");
      expect(timeLeft("2026-12-18T00:00:00.000Z", new Date("2026-12-19T00:00:00.000Z"))).toBe("Ended");
    });
  });

  describe(termEnd.name, () => {
    it("is the midnight UTC after the last day, whatever time the day is given at", () => {
      expect(termEnd("2027-12-31T00:00:00.000Z").toISOString()).toBe("2028-01-01T00:00:00.000Z");
      expect(termEnd("2027-12-31T18:30:00.000Z").toISOString()).toBe("2028-01-01T00:00:00.000Z");
    });
  });

  describe(hasStarted.name, () => {
    it("starts at its start time, not after", () => {
      expect(hasStarted("2026-12-22T00:00:00.000Z", new Date("2026-12-21T23:59:59.999Z"))).toBe(false);
      expect(hasStarted("2026-12-22T00:00:00.000Z", new Date("2026-12-22T00:00:00.000Z"))).toBe(true);
    });
  });

  describe(hasEnded.name, () => {
    it("is false through the last day and true from the next midnight UTC", () => {
      expect(hasEnded("2026-12-18T00:00:00.000Z", NOW)).toBe(false);
      expect(hasEnded("2026-12-17T00:00:00.000Z", NOW)).toBe(true);
      expect(hasEnded("2026-12-17T00:00:00.000Z", new Date("2026-12-17T23:59:59.999Z"))).toBe(false);
    });
  });

  describe(describeHardware.name, () => {
    it("reads as count and model", () => {
      expect(describeHardware({ gpuCount: 16, gpuModel: "H100" })).toBe("16× H100");
    });
  });
  describe(formatGpuCount.name, () => {
    it("says GPU for one and GPUs for any other count", () => {
      expect([0, 1, 2].map(formatGpuCount)).toEqual(["0 GPUs", "1 GPU", "2 GPUs"]);
    });
  });

  describe(describeTerm.name, () => {
    it("says until the last day once the term runs, and starts on the first day before it does", () => {
      expect(describeTerm({ startsAt: "2026-12-01", endsAt: "2027-03-31" }, NOW)).toBe("until Mar 31, 2027");
      expect(describeTerm({ startsAt: "2027-02-01", endsAt: "2027-07-31" }, NOW)).toBe("starts Feb 1, 2027");
    });
  });

  describe(reservedProviderName.name, () => {
    it("prefers the provider's name, then the host of its URI, then its address", () => {
      expect(reservedProviderName({ name: " Dallas DC ", hostUri: "https://provider.dallas.example:8443" }, "akash1p")).toBe("Dallas DC");
      expect(reservedProviderName({ name: null, hostUri: "https://provider.dallas.example:8443" }, "akash1p")).toBe("provider.dallas.example");
      expect(reservedProviderName({ name: "", hostUri: "not a url" }, "akash1p")).toBe("akash1p");
      expect(reservedProviderName(undefined, "akash1p")).toBe("akash1p");
    });
  });
});

const NOW = new Date("2026-12-18T12:00:00.000Z");
