import { describe, expect, it } from "bun:test";
import { secondsInDay } from "date-fns/constants";

import { CustomerTransactionsCsvExportQuerySchema, CustomerTransactionsQuerySchema, PaymentMethodDetailsSchema, PaymentMethodSchema } from "./stripe.schema";

describe("Stripe Schema", () => {
  describe("PaymentMethodSchema", () => {
    it("accepts payment method with card", () => {
      const result = PaymentMethodSchema.parse({
        id: "pm_123",
        type: "card",
        card: { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2025 }
      });
      expect(result.type).toBe("card");
      expect(result.card?.brand).toBe("visa");
    });

    it("accepts payment method with link", () => {
      const result = PaymentMethodSchema.parse({
        id: "pm_123",
        type: "link",
        link: { email: "user@test.com" }
      });
      expect(result.type).toBe("link");
      expect(result.link?.email).toBe("user@test.com");
    });

    it("rejects payment method without card or link", () => {
      expect(() => PaymentMethodSchema.parse({ id: "pm_123", type: "unknown" })).toThrow("At least one of card or link must be provided");
    });

    it("rejects payment method without id", () => {
      expect(() => PaymentMethodSchema.parse({ type: "card", card: { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2025 } })).toThrow();
    });
  });

  describe("PaymentMethodDetailsSchema", () => {
    it("accepts a charge payment method without id", () => {
      const result = PaymentMethodDetailsSchema.parse({
        type: "card",
        card: { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2025 }
      });
      expect(result.type).toBe("card");
      expect(result).not.toHaveProperty("id");
    });
  });

  describe("CustomerTransactionsQuerySchema", () => {
    it("accepts no dates", () => {
      const out = CustomerTransactionsQuerySchema.parse({});
      expect(out).toEqual({});
    });

    it("accepts only startDate", () => {
      const startDate = new Date();
      const out = CustomerTransactionsQuerySchema.parse({ startDate: startDate.toISOString() });
      expect(out).toEqual({ startDate: startDate.toISOString() });
    });

    it("accepts only endDate", () => {
      const endDate = new Date();
      const out = CustomerTransactionsQuerySchema.parse({ endDate: endDate.toISOString() });
      expect(out).toEqual({ endDate: endDate.toISOString() });
    });

    it("accepts both startDate and endDate when range ≤ 366 days", () => {
      const startDate = new Date();
      const endDate = new Date(startDate.getTime() + secondsInDay * 1000 * 366);
      const out = CustomerTransactionsQuerySchema.parse({
        startDate: startDate.toISOString(),
        endDate: endDate.toISOString()
      });
      expect(out).toEqual({
        startDate: startDate.toISOString(),
        endDate: endDate.toISOString()
      });
    });

    it("rejects when startDate > endDate", () => {
      expect(() =>
        CustomerTransactionsQuerySchema.parse({
          startDate: new Date("2025-01-02T00:00:00Z").toISOString(),
          endDate: new Date("2025-01-01T00:00:00Z").toISOString()
        })
      ).toThrow("Date range cannot exceed 366 days and startDate must be before endDate");
    });

    it("rejects when range > 366 days", () => {
      const startDate = new Date();
      const endDate = new Date(startDate.getTime() + secondsInDay * 1000 * 367);
      expect(() =>
        CustomerTransactionsQuerySchema.parse({
          startDate: startDate.toISOString(),
          endDate: endDate.toISOString()
        })
      ).toThrow("Date range cannot exceed 366 days and startDate must be before endDate");
    });
  });

  describe("CustomerTransactionsCsvExportQuerySchema", () => {
    it("accepts valid timezone", () => {
      const out = CustomerTransactionsCsvExportQuerySchema.parse({
        timezone: "America/New_York",
        startDate: "2023-01-01T00:00:00Z",
        endDate: "2023-01-02T00:00:00Z"
      });
      expect(out).toEqual({ timezone: "America/New_York", startDate: "2023-01-01T00:00:00Z", endDate: "2023-01-02T00:00:00Z" });
    });

    it.each(["UTC", "Asia/Kolkata", "Europe/Kyiv"])("accepts the %s zone a browser can report", timezone => {
      const out = CustomerTransactionsCsvExportQuerySchema.parse({ timezone, startDate: "2023-01-01T00:00:00Z", endDate: "2023-01-02T00:00:00Z" });

      expect(out.timezone).toBe(timezone);
    });

    it("rejects missing timezone", () => {
      expect(() => CustomerTransactionsCsvExportQuerySchema.parse({})).toThrow("Required");
    });

    it("rejects invalid timezone", () => {
      expect(() => CustomerTransactionsCsvExportQuerySchema.parse({ timezone: "Invalid/Timezone" })).toThrow("Invalid IANA timezone");
    });
  });
});
