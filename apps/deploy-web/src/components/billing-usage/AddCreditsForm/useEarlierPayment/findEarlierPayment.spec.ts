import type { BillingTransaction, StripeService } from "@akashnetwork/http-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { findEarlierPayment, RECORDING_GRACE_MS } from "./findEarlierPayment";

describe(findEarlierPayment.name, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["succeeded", "paid"],
    ["refunded", "paid"],
    ["failed", "not_charged"],
    ["canceled", "not_charged"],
    ["requires_action", "unfinished"],
    ["created", "pending"],
    ["pending", "pending"]
  ])("reads a %s transaction as %s", async (status, outcome) => {
    const { find } = setup({
      transactions: [
        { attemptKey: "another", status: "succeeded" },
        { attemptKey: "attempt", status }
      ]
    });

    expect(await find()).toBe(outcome);
  });

  it("asks for as many transactions as the API returns at once", async () => {
    const { find, getCustomerTransactions } = setup({ transactions: [] });

    await find();

    expect(getCustomerTransactions).toHaveBeenCalledWith({ limit: 100 });
  });

  it("keeps waiting for a payment sent moments ago that is not recorded yet", async () => {
    const { find } = setup({ transactions: [{ attemptKey: null, status: "succeeded" }], sentMsAgo: RECORDING_GRACE_MS - 1 });

    expect(await find()).toBe("pending");
  });

  it("takes a payment that is still not recorded after the grace period as never charged", async () => {
    const { find } = setup({ transactions: [{ attemptKey: "another", status: "succeeded" }], sentMsAgo: RECORDING_GRACE_MS });

    expect(await find()).toBe("not_charged");
  });

  it("doesn't take a payment as never charged from a read that began within the grace period", async () => {
    const { find } = setup({
      getCustomerTransactions: vi.fn(async () => {
        vi.setSystemTime(Date.now() + 2_000);
        return { transactions: [], totalCount: 0, hasMore: false };
      }),
      sentMsAgo: RECORDING_GRACE_MS - 1_000
    });

    expect(await find()).toBe("pending");
  });

  it("can't tell while the API leaves the attempt out of its transactions", async () => {
    const { find } = setup({ transactions: [{ status: "succeeded" }], sentMsAgo: RECORDING_GRACE_MS });

    expect(await find()).toBe("unknown");
  });

  it("keeps waiting when the transactions can't be read", async () => {
    const { find } = setup({ getCustomerTransactions: vi.fn().mockRejectedValue(new Error("network")), sentMsAgo: RECORDING_GRACE_MS });

    expect(await find()).toBe("pending");
  });

  it("keeps waiting when the transactions never answer", async () => {
    const { find } = setup({ getCustomerTransactions: vi.fn(() => new Promise<never>(() => undefined)), sentMsAgo: RECORDING_GRACE_MS });

    const outcome = find();
    await vi.advanceTimersByTimeAsync(5_000);

    expect(await outcome).toBe("pending");
  });

  function setup(input: {
    transactions?: Partial<BillingTransaction>[];
    getCustomerTransactions?: StripeService["getCustomerTransactions"];
    sentMsAgo?: number;
  }) {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    const transactions = (input.transactions ?? []).map(transaction => ({ type: "payment_intent", amount: 2000, ...transaction }) as BillingTransaction);
    const getCustomerTransactions = input.getCustomerTransactions ?? vi.fn().mockResolvedValue({ transactions });
    const stripe = mock<StripeService>({ getCustomerTransactions });

    return { find: () => findEarlierPayment(stripe, { key: "attempt", sentAt: Date.now() - (input.sentMsAgo ?? 0) }), getCustomerTransactions };
  }
});
