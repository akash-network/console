import type { BillingTransaction, StripeService } from "@akashnetwork/http-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { useTopUpAttemptKey } from "../useTopUpAttemptKey/useTopUpAttemptKey";
import { RECORDING_GRACE_MS } from "./findEarlierPayment";
import { EARLIER_PAYMENT_HOLD_MS, useEarlierPayment } from "./useEarlierPayment";

import { act, renderHook } from "@testing-library/react";

type Transactions = Awaited<ReturnType<StripeService["getCustomerTransactions"]>>;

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

  it("neither shows nor checks a left payment until it is known who pays", async () => {
    const { result, getCustomerTransactions, learnPayer, onPaid } = await setup({ statuses: ["succeeded"], isPayerKnown: false });
    expect(result.current.earlier.earlierPayment).toBeNull();
    expect(getCustomerTransactions).not.toHaveBeenCalled();

    await learnPayer();

    expect(result.current.earlier.earlierPayment).toEqual({ amount: 20, outcome: "paid" });
    expect(onPaid).toHaveBeenCalledOnce();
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

  it("keeps a payment that waits for the bank's authentication, so paying again resumes it", async () => {
    const { result } = await setup({ statuses: ["requires_action"] });

    expect(result.current.earlier.earlierPayment).toEqual({ amount: 20, outcome: "unfinished" });
    expect(result.current.attempt.getUnresolved("user_1")).not.toBeNull();
    expect(await act(() => result.current.earlier.holdsAnotherPayment())).toBe(false);
  });

  it("tells the user a left payment was refunded and forgets it", async () => {
    const { result } = await setup({ statuses: ["refunded"] });

    expect(result.current.earlier.earlierPayment).toEqual({ amount: 20, outcome: "refunded" });
    expect(result.current.attempt.getUnresolved("user_1")).toBeNull();
  });

  it("keeps a payment that is not recorded, so a retry can't charge twice and a late charge is still found", async () => {
    const { result, getCustomerTransactions, answerWith } = await setup({ statuses: [], sentMsAgo: RECORDING_GRACE_MS });
    expect(result.current.earlier.earlierPayment).toEqual({ amount: 20, outcome: "not_recorded" });
    expect(result.current.attempt.getUnresolved("user_1")).not.toBeNull();

    getCustomerTransactions.mockResolvedValue(answerWith("succeeded"));
    await act(() => vi.advanceTimersByTimeAsync(30_000));

    expect(result.current.earlier.earlierPayment).toEqual({ amount: 20, outcome: "paid" });
  });

  it("lets the user pay another way when the left payment is not recorded", async () => {
    const { result } = await setup({ statuses: [], sentMsAgo: RECORDING_GRACE_MS });

    expect(await act(() => result.current.earlier.holdsAnotherPayment())).toBe(false);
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
      const { result } = await setup({ statuses: ["created"], sentMsAgo: EARLIER_PAYMENT_HOLD_MS });

      expect(await act(() => result.current.earlier.holdsAnotherPayment())).toBe(false);
      expect(result.current.earlier.earlierPayment).toEqual({ amount: 20, outcome: "pending" });
    });

    it("keeps checking a payment that no longer holds others back, less often", async () => {
      const { result, getCustomerTransactions, onPaid } = await setup({ statuses: ["created", "succeeded"], sentMsAgo: EARLIER_PAYMENT_HOLD_MS });

      await act(() => vi.advanceTimersByTimeAsync(29_999));
      expect(getCustomerTransactions).toHaveBeenCalledOnce();

      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(result.current.earlier.earlierPayment).toEqual({ amount: 20, outcome: "paid" });
      expect(onPaid).toHaveBeenCalledOnce();
    });

    it("holds the new payment back when an older read still says pending after the earlier one was seen to go through", async () => {
      const { result, getCustomerTransactions, answerWith, onPaid } = await setup({ statuses: ["created"], sentMsAgo: EARLIER_PAYMENT_HOLD_MS });
      const watcherRead = Promise.withResolvers<Transactions>();
      const paymentRead = Promise.withResolvers<Transactions>();
      getCustomerTransactions.mockReturnValueOnce(watcherRead.promise).mockReturnValueOnce(paymentRead.promise);
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      let isHeld: Promise<boolean> | undefined;
      act(() => {
        isHeld = result.current.earlier.holdsAnotherPayment();
      });

      await act(async () => watcherRead.resolve(answerWith("succeeded")));
      await act(async () => paymentRead.resolve(answerWith("created")));

      expect(await isHeld).toBe(true);
      expect(result.current.earlier.earlierPayment).toEqual({ amount: 20, outcome: "paid" });
      expect(onPaid).toHaveBeenCalledOnce();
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

    it("still tells the user when it takes a moment to know who pays", async () => {
      const first = await setup({ attempt: null });
      act(() => first.result.current.earlier.rememberSetup(50));
      first.unmount();

      const { result, learnPayer } = await setup({ attempt: null, isPayerKnown: false });
      await learnPayer();

      expect(result.current.earlier.earlierPayment).toEqual({ amount: 50, outcome: "not_charged" });
    });

    it("says nothing about a payment started before it was known who pays", async () => {
      const { result, learnPayer } = await setup({ attempt: null, isPayerKnown: false });
      act(() => result.current.earlier.dismiss());
      act(() => result.current.earlier.rememberSetup(50));

      await learnPayer();

      expect(result.current.earlier.earlierPayment).toBeNull();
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

  async function setup(input: { statuses?: string[]; attempt?: null; sentMsAgo?: number; userId?: string; isPayerKnown?: boolean }) {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    const key = input.attempt === null ? undefined : renderHook(() => useTopUpAttemptKey({})).result.current.resolve(ATTEMPT);
    vi.setSystemTime(Date.now() + (input.sentMsAgo ?? 0));

    const statuses = input.statuses ?? [];
    let reads = 0;
    const answerWith = (status: string): Transactions => ({
      transactions: [{ attemptKey: key, status } as BillingTransaction],
      totalCount: 1,
      hasMore: false
    });
    const getCustomerTransactions = vi.fn(async () =>
      statuses.length ? answerWith(statuses[Math.min(reads++, statuses.length - 1)]) : { transactions: [], totalCount: 0, hasMore: false }
    );
    const stripe = mock<StripeService>({ getCustomerTransactions });
    const onPaid = vi.fn();
    const renders: ReturnType<typeof useEarlierPayment>["earlierPayment"][] = [];
    const view = renderHook(
      ({ isPayerKnown }) => {
        const attempt = useTopUpAttemptKey({});
        const earlier = useEarlierPayment({ userId: input.userId ?? "user_1", isPayerKnown, stripe, attempt, onPaid });
        renders.push(earlier.earlierPayment);
        return { attempt, earlier };
      },
      { initialProps: { isPayerKnown: input.isPayerKnown ?? true } }
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    const learnPayer = async () => {
      view.rerender({ isPayerKnown: true });
      await act(() => vi.advanceTimersByTimeAsync(0));
    };

    return { ...view, learnPayer, firstRender: renders[0], getCustomerTransactions, answerWith, onPaid };
  }
});
