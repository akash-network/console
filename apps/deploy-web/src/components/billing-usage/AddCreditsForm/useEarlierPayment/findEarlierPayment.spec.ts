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
    ["refunded", "refunded"],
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

  it("keeps waiting for a failed payment that Stripe never gave an answer for", async () => {
    const { find } = setup({ transactions: [{ attemptKey: "attempt", status: "failed", mayStillCharge: true }] });

    expect(await find()).toBe("pending");
  });

  it("takes a failed payment the API answered with a refusal as never charged", async () => {
    const { find } = setup({ transactions: [{ attemptKey: "attempt", status: "failed", mayStillCharge: true }], isAnswered: true });

    expect(await find()).toBe("not_charged");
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

  it("only says a payment is not recorded after the grace period, since its request may still arrive", async () => {
    const { find } = setup({ transactions: [{ attemptKey: "another", status: "succeeded" }], sentMsAgo: RECORDING_GRACE_MS });

    expect(await find()).toBe("not_recorded");
  });

  it("takes a payment the API refused without recording it as never charged", async () => {
    const { find } = setup({ transactions: [{ attemptKey: "another", status: "succeeded" }], isAnswered: true });

    expect(await find()).toBe("not_charged");
  });

  it("doesn't give up on a payment from a read that began within the grace period", async () => {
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
    isAnswered?: boolean;
  }) {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    const transactions = (input.transactions ?? []).map(transaction => ({ type: "payment_intent", amount: 2000, ...transaction }) as BillingTransaction);
    const getCustomerTransactions = input.getCustomerTransactions ?? vi.fn().mockResolvedValue({ transactions });
    const stripe = mock<StripeService>({ getCustomerTransactions });

    const sentAt = input.isAnswered ? 0 : Date.now() - (input.sentMsAgo ?? 0);

    return { find: () => findEarlierPayment(stripe, { key: "attempt", sentAt }), getCustomerTransactions };
  }
});
