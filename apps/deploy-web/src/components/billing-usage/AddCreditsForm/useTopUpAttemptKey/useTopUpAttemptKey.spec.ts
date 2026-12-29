import { afterEach, describe, expect, it, vi } from "vitest";

import { useTopUpAttemptKey } from "./useTopUpAttemptKey";

import { renderHook } from "@testing-library/react";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STORAGE_KEY = "add-credits-attempt";
const INPUT = { userId: "user_1", amount: 100, paymentMethodId: "pm_1" };

describe(useTopUpAttemptKey.name, () => {
  afterEach(() => {
    window.sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it("resolves a uuid attempt key", () => {
    const { result } = setup();

    expect(result.current.resolve(INPUT)).toMatch(UUID_PATTERN);
  });

  it("reuses the key while the purchase params are unchanged", () => {
    const { result } = setup();

    const first = result.current.resolve(INPUT);

    expect(result.current.resolve(INPUT)).toBe(first);
  });

  it("rotates the key when the amount changes", () => {
    const { result } = setup();

    const first = result.current.resolve(INPUT);

    expect(result.current.resolve({ ...INPUT, amount: 200 })).not.toBe(first);
  });

  it("rotates the key when the payment method changes", () => {
    const { result } = setup();

    const first = result.current.resolve(INPUT);

    expect(result.current.resolve({ ...INPUT, paymentMethodId: "pm_2" })).not.toBe(first);
  });

  it("rotates the key when the user changes", () => {
    const { result } = setup();

    const first = result.current.resolve(INPUT);

    expect(result.current.resolve({ ...INPUT, userId: "user_2" })).not.toBe(first);
  });

  it("mints a fresh key after the attempt is cleared", () => {
    const { result } = setup();

    const first = result.current.resolve(INPUT);
    result.current.clear(first);

    expect(result.current.resolve(INPUT)).not.toBe(first);
  });

  it("rotates the key after a definitive 402 decline", () => {
    const { result } = setup();

    const first = result.current.resolve(INPUT);
    result.current.clearIfConcluded(first, { response: { status: 402, data: { code: "card_declined" } } });

    expect(result.current.resolve(INPUT)).not.toBe(first);
  });

  it("rotates the key after a 409 idempotency-key mismatch", () => {
    const { result } = setup();

    const first = result.current.resolve(INPUT);
    result.current.clearIfConcluded(first, { response: { status: 409, data: { code: "idempotency_key_mismatch" } } });

    expect(result.current.resolve(INPUT)).not.toBe(first);
  });

  it("keeps the key after a 409 conflict that is not a key mismatch", () => {
    const { result } = setup();

    const first = result.current.resolve(INPUT);
    result.current.clearIfConcluded(first, { response: { status: 409, data: { code: "conflict" } } });

    expect(result.current.resolve(INPUT)).toBe(first);
  });

  it("keeps the key after an unknown-outcome failure", () => {
    const { result } = setup();

    const first = result.current.resolve(INPUT);
    result.current.clearIfConcluded(first, { response: { status: 500 } });
    result.current.clearIfConcluded(first, new Error("network down"));

    expect(result.current.resolve(INPUT)).toBe(first);
  });

  it("reuses a stored key that is still inside the 24h replay window", () => {
    const storedKey = "11111111-2222-4333-8444-555555555555";
    seedStoredAttempt({ key: storedKey, ageMs: 23 * 60 * 60 * 1000 });
    const { result } = setup();

    expect(result.current.resolve(INPUT)).toBe(storedKey);
  });

  it("ignores a stored key older than the 24h replay window", () => {
    const staleKey = "11111111-2222-4333-8444-555555555555";
    seedStoredAttempt({ key: staleKey, ageMs: 25 * 60 * 60 * 1000 });
    const { result } = setup();

    expect(result.current.resolve(INPUT)).not.toBe(staleKey);
  });

  it("replays the same key after a remount with identical params", () => {
    const first = setup();
    const key = first.result.current.resolve(INPUT);
    first.unmount();

    const second = setup();

    expect(second.result.current.resolve(INPUT)).toBe(key);
  });

  it("mints a fresh key when params differ after a remount", () => {
    const first = setup();
    const key = first.result.current.resolve(INPUT);
    first.unmount();

    const second = setup();

    expect(second.result.current.resolve({ ...INPUT, amount: 200 })).not.toBe(key);
  });

  it("returns a key even when sessionStorage writes throw", () => {
    vi.spyOn(window.sessionStorage, "setItem").mockImplementation(() => {
      throw new Error("storage blocked");
    });
    const { result } = setup();

    expect(result.current.resolve(INPUT)).toMatch(UUID_PATTERN);
  });

  it("restores an unresolved wallet after a remount without minting another attempt", () => {
    const first = setup();
    const key = first.result.current.resolve({ ...INPUT, walletType: "apple_pay" });
    first.unmount();
    const second = setup();

    expect(second.result.current.getWalletAttempt(INPUT)).toEqual({ paymentMethodId: "pm_1", type: "apple_pay" });
    expect(second.result.current.resolve(INPUT)).toBe(key);
    window.sessionStorage.clear();
    expect(second.result.current.getWalletAttempt(INPUT)).toEqual({ paymentMethodId: "pm_1", type: "apple_pay" });
    expect(second.result.current.resolve(INPUT)).toBe(key);
  });

  it("releases a pending wallet only once its attempt concludes", () => {
    const { result } = setup();
    const first = result.current.resolve({ ...INPUT, walletType: "google_pay" });
    result.current.clearIfConcluded(first, new Error("network"));
    expect(result.current.getWalletAttempt(INPUT)).toEqual({ paymentMethodId: "pm_1", type: "google_pay" });

    result.current.clearIfConcluded(first, { response: { status: 402 } });

    expect(result.current.getWalletAttempt(INPUT)).toBeNull();
  });

  it("does not restore a wallet for a different user or amount", () => {
    const { result } = setup();
    result.current.resolve({ ...INPUT, walletType: "apple_pay" });

    expect(result.current.getWalletAttempt({ userId: "other", amount: 100 })).toBeNull();
    expect(result.current.getWalletAttempt({ userId: "user_1", amount: 200 })).toBeNull();
  });

  it("retains the pending wallet in memory when persistence is unavailable", () => {
    vi.spyOn(window.sessionStorage, "setItem").mockImplementation(() => {
      throw new Error("storage blocked");
    });
    const { result } = setup();
    const key = result.current.resolve({ ...INPUT, walletType: "apple_pay" });
    window.sessionStorage.clear();

    expect(result.current.getWalletAttempt(INPUT)).toEqual({ paymentMethodId: "pm_1", type: "apple_pay" });
    expect(result.current.resolve(INPUT)).toBe(key);
  });

  it("expires the in-memory wallet at the end of the replay window", () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const { result } = setup();
    result.current.resolve({ ...INPUT, walletType: "apple_pay" });
    window.sessionStorage.clear();

    clock.mockReturnValue(now + 24 * 60 * 60 * 1000 - 1);
    expect(result.current.getWalletAttempt(INPUT)).toEqual({ paymentMethodId: "pm_1", type: "apple_pay" });

    clock.mockReturnValue(now + 24 * 60 * 60 * 1000);
    expect(result.current.getWalletAttempt(INPUT)).toBeNull();
  });

  it("keeps an attempt retried at the end of the replay window until that retry has aged out too", () => {
    const now = 1_800_000_000_000;
    const day = 24 * 60 * 60 * 1000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const { result } = setup();
    const key = result.current.resolve(INPUT);
    clock.mockReturnValue(now + day - 1);
    result.current.resolve(INPUT);

    clock.mockReturnValue(now + 2 * day - 2);
    expect(result.current.getUnresolved("user_1")?.key).toBe(key);

    clock.mockReturnValue(now + 2 * day - 1);
    expect(result.current.getUnresolved("user_1")).toBeNull();
  });

  it("has no unresolved attempt before one is sent and after it concludes", () => {
    const { result } = setup();
    expect(result.current.getUnresolved("user_1")).toBeNull();

    result.current.clear(result.current.resolve(INPUT));

    expect(result.current.getUnresolved("user_1")).toBeNull();
  });

  it("names the unresolved attempt after a remount, for its own user only", () => {
    vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const first = setup();
    const key = first.result.current.resolve(INPUT);
    first.unmount();

    const { result } = setup();

    expect(result.current.getUnresolved("user_1")).toEqual({ key, amount: 100, paymentMethodId: "pm_1", sentAt: 1_800_000_000_000 });
    expect(result.current.getUnresolved("user_2")).toBeNull();
  });

  it("dates the unresolved attempt from its last retry", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const { result } = setup();
    result.current.resolve(INPUT);

    clock.mockReturnValue(1_800_000_060_000);
    result.current.resolve(INPUT);

    expect(result.current.getUnresolved("user_1")?.sentAt).toBe(1_800_000_060_000);
  });

  it("dates an attempt stored before retries were recorded from its creation", () => {
    vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    seedStoredAttempt({ key: "11111111-2222-4333-8444-555555555555", ageMs: 1000 });

    expect(setup().result.current.getUnresolved("user_1")?.sentAt).toBe(1_799_999_999_000);
  });

  it("keeps an answered attempt replayable while nothing of it is still on its way", () => {
    const { result } = setup();
    const key = result.current.resolve(INPUT);

    result.current.markAnswered(key);

    expect(result.current.getUnresolved("user_1")?.sentAt).toBe(0);
    expect(result.current.resolve(INPUT)).toBe(key);
  });

  it("still counts the first delivery as on its way when only its retry was answered", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const { result } = setup();
    const key = result.current.resolve(INPUT);
    clock.mockReturnValue(1_800_000_060_000);
    result.current.resolve(INPUT);

    result.current.markAnswered(key);
    expect(result.current.getUnresolved("user_1")?.sentAt).toBe(1_800_000_000_000);

    result.current.resolve(INPUT);
    result.current.markAnswered(key);
    expect(result.current.getUnresolved("user_1")?.sentAt).toBe(1_800_000_000_000);
  });

  it("keeps an attempt from a payment for another organization", () => {
    const first = setup({ organizationId: "org_1" });
    const key = first.result.current.resolve(INPUT);
    first.unmount();

    const other = setup({ organizationId: "org_2" });
    expect(other.result.current.getUnresolved("user_1")).toBeNull();
    expect(other.result.current.resolve(INPUT)).not.toBe(key);
    other.unmount();

    const { result } = setup({ organizationId: "org_1" });
    expect(result.current.getUnresolved("user_1")?.key).toBe(key);
    expect(result.current.resolve(INPUT)).toBe(key);
  });

  it("replays an attempt stored before organizations were recorded", () => {
    const key = "11111111-2222-4333-8444-555555555555";
    seedStoredAttempt({ key, ageMs: 1000 });

    expect(setup({ organizationId: "org_1" }).result.current.resolve(INPUT)).toBe(key);
  });

  it("marks nothing as answered without an attempt", () => {
    const { result } = setup();

    result.current.markAnswered("unknown");

    expect(result.current.getUnresolved("user_1")).toBeNull();
  });

  it.each([
    { payment: "a different amount", change: { amount: 200 } },
    { payment: "a different payment method", change: { paymentMethodId: "pm_2" } }
  ])("still replays an attempt after a later payment for $payment", ({ change }) => {
    const first = setup();
    const key = first.result.current.resolve(INPUT);
    const laterKey = first.result.current.resolve({ ...INPUT, ...change });
    first.unmount();

    const { result } = setup();

    expect(result.current.resolve(INPUT)).toBe(key);
    expect(result.current.resolve({ ...INPUT, ...change })).toBe(laterKey);
  });

  it("reports an attempt again once the later payment has concluded", () => {
    const { result } = setup();
    const key = result.current.resolve(INPUT);
    const laterKey = result.current.resolve({ ...INPUT, amount: 200 });

    result.current.clear(laterKey);

    expect(result.current.getUnresolved("user_1")?.key).toBe(key);
  });

  it("reports the attempt that was sent last", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const { result } = setup();
    result.current.resolve(INPUT);
    clock.mockReturnValue(1_800_000_060_000);
    const laterKey = result.current.resolve({ ...INPUT, amount: 200 });

    expect(result.current.getUnresolved("user_1")?.key).toBe(laterKey);
  });

  it("reports an attempt that may still be on its way ahead of a later one that was answered", () => {
    const { result } = setup();
    const key = result.current.resolve(INPUT);

    result.current.markAnswered(result.current.resolve({ ...INPUT, amount: 200 }));

    expect(result.current.getUnresolved("user_1")?.key).toBe(key);
  });

  it("finds a pending wallet behind a later card payment of the same amount", () => {
    const { result } = setup();
    result.current.resolve({ ...INPUT, walletType: "apple_pay" });
    result.current.resolve({ ...INPUT, paymentMethodId: "pm_2" });

    expect(result.current.getWalletAttempt(INPUT)).toEqual({ paymentMethodId: "pm_1", type: "apple_pay" });
  });

  it("starts afresh from a stored value it can't read", () => {
    window.sessionStorage.setItem(STORAGE_KEY, "{");

    expect(setup().result.current.getUnresolved("user_1")).toBeNull();
  });

  function seedStoredAttempt(input: { key: string; ageMs: number }) {
    window.sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ key: input.key, amountCents: 10000, paymentMethodId: INPUT.paymentMethodId, userId: INPUT.userId, createdAt: Date.now() - input.ageMs })
    );
  }

  function setup(input: { organizationId?: string } = {}) {
    return renderHook(() => useTopUpAttemptKey(input));
  }
});
