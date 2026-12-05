import { mock } from "@akashnetwork/dev-config/test/mock";
import type { ApiManagedWalletOutput } from "@akashnetwork/http-sdk";
import { afterEach, describe, expect, it, vi } from "bun:test";
import addDays from "date-fns/addDays";
import addHours from "date-fns/addHours";
import subDays from "date-fns/subDays";
import subHours from "date-fns/subHours";

import type { DEPENDENCIES } from "./useTrialStatus";
import { useTrialStatus } from "./useTrialStatus";

import { renderHook } from "@testing-library/react";

describe(useTrialStatus.name, () => {
  const NOW_FAR_FROM_ANY_DST_CHANGE = new Date(2026, 5, 5, 9, 0, 0);

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports the days left until the trial expires", () => {
    const now = pinClockTo(NOW_FAR_FROM_ANY_DST_CHANGE);

    const { result } = setup({ trialEndsAt: addDays(now, 12) });

    expect(result.current.daysLeft).toBe(12);
    expect(result.current.isExpired).toBe(false);
  });

  it("keeps a trial expiring later the same day running", () => {
    const now = pinClockTo(NOW_FAR_FROM_ANY_DST_CHANGE);

    const { result } = setup({ trialEndsAt: addHours(now, 6) });

    expect(result.current.daysLeft).toBe(1);
    expect(result.current.isExpired).toBe(false);
  });

  it("marks the trial expired once its timestamp has passed", () => {
    const now = pinClockTo(NOW_FAR_FROM_ANY_DST_CHANGE);

    const { result } = setup({ trialEndsAt: subHours(now, 1) });

    expect(result.current.daysLeft).toBe(0);
    expect(result.current.isExpired).toBe(true);
  });

  it("clamps an elapsed trial to zero days left", () => {
    const now = pinClockTo(NOW_FAR_FROM_ANY_DST_CHANGE);

    const { result } = setup({ trialEndsAt: subDays(now, 3) });

    expect(result.current.daysLeft).toBe(0);
    expect(result.current.isExpired).toBe(true);
  });

  it("drains the bar in step with the days left", () => {
    const now = pinClockTo(NOW_FAR_FROM_ANY_DST_CHANGE);

    const { result } = setup({ trialEndsAt: addDays(now, 15), trialDurationDays: 30 });

    expect(result.current.daysRemainingPercent).toBe(50);
  });

  it("takes the trial length from the wallet rather than a local default", () => {
    const now = pinClockTo(NOW_FAR_FROM_ANY_DST_CHANGE);

    const { result } = setup({ trialEndsAt: addDays(now, 45), trialDurationDays: 45 });

    expect(result.current.totalDays).toBe(45);
    expect(result.current.daysLeft).toBe(45);
    expect(result.current.daysRemainingPercent).toBe(100);
  });

  it("keeps the bar full while the trial window is still unknown", () => {
    const { result } = setup({ trialEndsAt: null, trialDurationDays: null });

    expect(result.current.daysRemainingPercent).toBe(100);
  });

  it("leaves the countdown unknown when the wallet reports no trial window", () => {
    const { result } = setup({ trialEndsAt: null, trialDurationDays: null });

    expect(result.current.totalDays).toBeNull();
    expect(result.current.daysLeft).toBeNull();
    expect(result.current.isExpired).toBe(false);
  });

  it("leaves the countdown unknown when the wallet reports an expiry without a duration", () => {
    const now = pinClockTo(NOW_FAR_FROM_ANY_DST_CHANGE);

    const { result } = setup({ trialEndsAt: addDays(now, 12), trialDurationDays: null });

    expect(result.current.daysLeft).toBeNull();
  });

  function pinClockTo(now: Date) {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    return now;
  }

  function setup(input: { trialEndsAt: Date | null; trialDurationDays?: number | null; isTrialing?: boolean }) {
    const useWallet: typeof DEPENDENCIES.useWallet = () => mock<ReturnType<typeof DEPENDENCIES.useWallet>>({ isTrialing: input.isTrialing ?? true });

    const useManagedWallet: typeof DEPENDENCIES.useManagedWallet = () =>
      mock<ReturnType<typeof DEPENDENCIES.useManagedWallet>>({
        wallet: mock<ApiManagedWalletOutput>({
          trialEndsAt: input.trialEndsAt ? input.trialEndsAt.toISOString() : null,
          trialDurationDays: input.trialDurationDays === undefined ? 30 : input.trialDurationDays
        })
      });

    const useServices: typeof DEPENDENCIES.useServices = () =>
      mock<ReturnType<typeof DEPENDENCIES.useServices>>({
        publicConfig: mock<ReturnType<typeof DEPENDENCIES.useServices>["publicConfig"]>({
          NEXT_PUBLIC_TRIAL_DEPLOYMENTS_DURATION_HOURS: 24
        })
      });

    return renderHook(() => useTrialStatus({ dependencies: { useWallet, useManagedWallet, useServices } }));
  }
});
