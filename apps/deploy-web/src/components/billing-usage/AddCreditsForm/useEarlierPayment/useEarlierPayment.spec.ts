import type { BillingTransaction, StripeService } from "@akashnetwork/http-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { useTopUpAttemptKey } from "../useTopUpAttemptKey/useTopUpAttemptKey";
import { EARLIER_PAYMENT_HOLD_MS, useEarlierPayment } from "./useEarlierPayment";

import { act, renderHook } from "@testing-library/react";

const ATTEMPT = { userId: "user_1", amount: 20, paymentMethodId: "pm_1" };

describe(useEarlierPayment.name, () => {
  afterEach(() => {
    window.sessionStorage.clear();
    vi.useRealTimers();
  });

  it("has nothing to report when no payment was left", async () => {
    const { result, getCustomerTransactions } = await setup({ attempt: null });

    expect(result.current.earlier.earlierPayment).toBeNull();
    expect(getCustomerTransactions).not.toHaveBeenCalled();
  });

  it("reports a payment left by a reload as being checked from the first render", async () => {
    const { firstRender } = await setup({ statuses: ["succeeded"] });

    expect(firstRender).toEqual({ amount: 20, outcome: "checking" });
  });

  it("tells the user a left payment went through, once, and forgets it", async () => {
    const { result, onPaid } = await setup({ statuses: ["succeeded"] });

    expect(result.current.earlier.earlierPayment).toEqual({ amount: 20, outcome: "paid" });
    expect(result.current.attempt.getUnresolved("user_1")).toBeNull();
    expect(onPaid).toHaveBeenCalledOnce();
  });

  it("tells the user a left payment never charged them and forgets it", async () => {
    const { result, onPaid } = await setup({ statuses: ["failed"] });

    expect(result.current.earlier.earlierPayment).toEqual({ amount: 20, outcome: "not_charged" });
    expect(result.current.attempt.getUnresolved("user_1")).toBeNull();
    expect(onPaid).not.toHaveBeenCalled();
  });

  it("checks a pending payment again until it is decided", async () => {
    const { result, getCustomerTransactions } = await setup({ statuses: ["created", "created", "succeeded"] });
    expect(result.current.earlier.earlierPayment).toEqual({ amount: 20, outcome: "pending" });
    expect(result.current.attempt.getUnresolved("user_1")).not.toBeNull();

    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(result.current.earlier.earlierPayment).toEqual({ amount: 20, outcome: "paid" });

    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(getCustomerTransactions).toHaveBeenCalledTimes(3);
  });

  it("stops checking once the form is gone", async () => {
    const { unmount, getCustomerTransactions } = await setup({ statuses: ["created"] });

    unmount();
    await vi.advanceTimersByTimeAsync(30_000);

    expect(getCustomerTransactions).toHaveBeenCalledOnce();
  });

  it("drops the answer of a check the user has moved on from", async () => {
    const { result } = await setup({ statuses: ["created", "succeeded"] });

    act(() => result.current.earlier.dismiss());
    await act(() => vi.advanceTimersByTimeAsync(30_000));

    expect(result.current.earlier.earlierPayment).toBeNull();
    expect(result.current.attempt.getUnresolved("user_1")).not.toBeNull();
  });

  describe("when the user wants to pay another way", () => {
    it.each([
      ["created", true],
      ["succeeded", true],
      ["failed", false]
    ])("answers whether a %s payment holds it back: %s", async (status, isHeld) => {
      const { result } = await setup({ statuses: ["created", status] });

      expect(await act(() => result.current.earlier.holdsAnotherPayment())).toBe(isHeld);
    });

    it("holds nothing back without an earlier payment", async () => {
      const { result } = await setup({ attempt: null });

      expect(await act(() => result.current.earlier.holdsAnotherPayment())).toBe(false);
    });

    it("lets a payment the bank keeps pending hold others back only for a while", async () => {
      const { result, getCustomerTransactions } = await setup({ statuses: ["created"], sentMsAgo: EARLIER_PAYMENT_HOLD_MS });

      expect(await act(() => result.current.earlier.holdsAnotherPayment())).toBe(false);
      expect(result.current.earlier.earlierPayment).toEqual({ amount: 20, outcome: "pending" });
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(getCustomerTransactions).toHaveBeenCalledTimes(2);
    });

    it("keeps checking the payment that held the new one back", async () => {
      const { result } = await setup({ statuses: ["created", "created", "created", "succeeded"] });
      act(() => result.current.earlier.dismiss());

      await act(() => result.current.earlier.holdsAnotherPayment());
      await act(() => vi.advanceTimersByTimeAsync(6_000));

      expect(result.current.earlier.earlierPayment).toEqual({ amount: 20, outcome: "paid" });
    });
  });

  describe("when the payment method was never confirmed", () => {
    it("tells the user after a reload that they weren't charged, and says it once", async () => {
      const first = await setup({ attempt: null });
      act(() => first.result.current.earlier.rememberSetup(50));
      first.unmount();

      const second = await setup({ attempt: null });
      expect(second.result.current.earlier.earlierPayment).toEqual({ amount: 50, outcome: "not_charged" });
      second.unmount();

      const third = await setup({ attempt: null });
      expect(third.result.current.earlier.earlierPayment).toBeNull();
    });

    it("tells the user who stopped waiting that they weren't charged", async () => {
      const { result } = await setup({ attempt: null });
      act(() => result.current.earlier.rememberSetup(50));

      act(() => result.current.earlier.watch());

      expect(result.current.earlier.earlierPayment).toEqual({ amount: 50, outcome: "not_charged" });
    });

    it("says nothing once the payment method was confirmed", async () => {
      const { result } = await setup({ attempt: null });
      act(() => result.current.earlier.rememberSetup(50));
      act(() => result.current.earlier.forgetSetup());

      act(() => result.current.earlier.watch());

      expect(result.current.earlier.earlierPayment).toBeNull();
    });

    it("says nothing to another user", async () => {
      const first = await setup({ attempt: null });
      act(() => first.result.current.earlier.rememberSetup(50));
      first.unmount();

      const second = await setup({ attempt: null, userId: "user_2" });

      expect(second.result.current.earlier.earlierPayment).toBeNull();
    });
  });

  it("works on without session storage", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    const { result } = await setup({ attempt: null });

    expect(() => result.current.earlier.rememberSetup(50)).not.toThrow();
    vi.restoreAllMocks();
  });

  async function setup(input: { statuses?: string[]; attempt?: null; sentMsAgo?: number; userId?: string }) {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    const key = input.attempt === null ? undefined : renderHook(() => useTopUpAttemptKey()).result.current.resolve(ATTEMPT);
    vi.setSystemTime(Date.now() + (input.sentMsAgo ?? 0));

    const statuses = input.statuses ?? [];
    let reads = 0;
    const getCustomerTransactions = vi.fn(async () => {
      const status = statuses[Math.min(reads++, statuses.length - 1)];
      return { transactions: [{ attemptKey: key, status } as BillingTransaction], totalCount: 1, hasMore: false };
    });
    const stripe = mock<StripeService>({ getCustomerTransactions });
    const onPaid = vi.fn();
    const renders: ReturnType<typeof useEarlierPayment>["earlierPayment"][] = [];
    const view = renderHook(() => {
      const attempt = useTopUpAttemptKey();
      const earlier = useEarlierPayment({ userId: input.userId ?? "user_1", stripe, attempt, onPaid });
      renders.push(earlier.earlierPayment);
      return { attempt, earlier };
    });
    await act(() => vi.advanceTimersByTimeAsync(0));

    return { ...view, firstRender: renders[0], getCustomerTransactions, onPaid };
  }
});
