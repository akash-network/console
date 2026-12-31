import { describe, expect, it } from "vitest";

import { averageFee, dailyFees, dailyTransactions, failedShare } from "./transactionTrends";

describe("transaction trends", () => {
  it("gives a point of several days per day", () => {
    const point = pointOf({ dayCount: 4 });

    expect(dailyTransactions(point)).toBe(50);
    expect(dailyFees(point)).toBe(100_000);
  });

  it("gives the failed share and the average fee per transaction", () => {
    const point = pointOf({});

    expect(failedShare(point)).toBe(0.05);
    expect(averageFee(point)).toBe(2_000);
  });

  it("has neither for a day without transactions", () => {
    const point = pointOf({ transactionCount: 0, failedCount: 0, fees: [] });

    expect(failedShare(point)).toBeNull();
    expect(averageFee(point)).toBeNull();
    expect(dailyFees(point)).toBe(0);
  });

  function pointOf(input: { dayCount?: number; transactionCount?: number; failedCount?: number; fees?: { denom: string; amount: string }[] }) {
    return {
      day: "2026-12-22",
      dayCount: 1,
      transactionCount: 200,
      failedCount: 10,
      gasUsed: 1,
      gasWanted: 2,
      fees: [
        { denom: "uact", amount: "999" },
        { denom: "uakt", amount: "400000" }
      ],
      ...input
    };
  }
});
