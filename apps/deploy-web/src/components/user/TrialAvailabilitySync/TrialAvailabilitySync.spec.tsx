import type { ApiManagedWalletOutput } from "@akashnetwork/http-sdk";
import type { LoggerService } from "@akashnetwork/logging";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { CustomUserProfile } from "@src/types/user";
import {
  type DEPENDENCIES,
  MAX_PROFILE_RECHECKS,
  MAX_QUICK_PROFILE_RECHECKS,
  PROFILE_RECHECK_DELAY_MS,
  SLOW_PROFILE_RECHECK_DELAY_MS,
  TrialAvailabilitySync
} from "./TrialAvailabilitySync";

import { act, render } from "@testing-library/react";

type SyncInput = {
  emailVerified?: boolean;
  isTrialUnavailable?: boolean;
  wallet?: ApiManagedWalletOutput;
  isInitializing?: boolean;
  isLookupFailed?: boolean;
  isSignedOut?: boolean;
  profileError?: Error;
};

describe(TrialAvailabilitySync.name, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("re-reads the profile after the delay while a verified account has neither a wallet nor a refused trial", async () => {
    const { checkSession, advance } = setup({});

    await advance(PROFILE_RECHECK_DELAY_MS - 1);
    expect(checkSession).not.toHaveBeenCalled();

    await advance(1);
    expect(checkSession).toHaveBeenCalledTimes(1);

    await advance(PROFILE_RECHECK_DELAY_MS);
    expect(checkSession).toHaveBeenCalledTimes(2);
  });

  it("starts the next re-read only after the delay has passed since the previous one settled", async () => {
    const { checkSession, advance, settleRecheck } = setup({ isRecheckHeld: true });

    await advance(PROFILE_RECHECK_DELAY_MS * 4);
    expect(checkSession).toHaveBeenCalledTimes(1);

    await settleRecheck();
    await advance(PROFILE_RECHECK_DELAY_MS - 1);
    expect(checkSession).toHaveBeenCalledTimes(1);

    await advance(1);
    expect(checkSession).toHaveBeenCalledTimes(2);
  });

  it("starts no second re-read while one is in flight, even when the wait is restarted", async () => {
    const { checkSession, advance, rerender, settleRecheck } = setup({ isRecheckHeld: true });
    await advance(PROFILE_RECHECK_DELAY_MS);

    rerender({ isInitializing: true });
    rerender({});
    await advance(PROFILE_RECHECK_DELAY_MS * 3);
    expect(checkSession).toHaveBeenCalledTimes(1);

    await settleRecheck();
    await advance(PROFILE_RECHECK_DELAY_MS);
    expect(checkSession).toHaveBeenCalledTimes(2);
  });

  it("stops once the profile says the trial is unavailable", async () => {
    const { checkSession, advance, rerender } = setup({});
    await advance(PROFILE_RECHECK_DELAY_MS);

    rerender({ isTrialUnavailable: true });
    await advance(PROFILE_RECHECK_DELAY_MS * 3);

    expect(checkSession).toHaveBeenCalledTimes(1);
  });

  it("stops once the wallet shows up", async () => {
    const { checkSession, advance, rerender } = setup({});
    await advance(PROFILE_RECHECK_DELAY_MS);

    rerender({ wallet: mock<ApiManagedWalletOutput>() });
    await advance(PROFILE_RECHECK_DELAY_MS * 3);

    expect(checkSession).toHaveBeenCalledTimes(1);
  });

  it("re-reads less often once the quick re-reads are spent", async () => {
    const { checkSession, advance } = setup({});
    await advance(PROFILE_RECHECK_DELAY_MS * MAX_QUICK_PROFILE_RECHECKS);
    expect(checkSession).toHaveBeenCalledTimes(MAX_QUICK_PROFILE_RECHECKS);

    await advance(SLOW_PROFILE_RECHECK_DELAY_MS - PROFILE_RECHECK_DELAY_MS);
    expect(checkSession).toHaveBeenCalledTimes(MAX_QUICK_PROFILE_RECHECKS);

    await advance(PROFILE_RECHECK_DELAY_MS);
    expect(checkSession).toHaveBeenCalledTimes(MAX_QUICK_PROFILE_RECHECKS + 1);
  });

  it("gives up after the maximum number of re-reads, even across re-renders", async () => {
    const { checkSession, advance, rerender } = setup({});
    const slowRechecks = MAX_PROFILE_RECHECKS - MAX_QUICK_PROFILE_RECHECKS;

    await advance(PROFILE_RECHECK_DELAY_MS * MAX_QUICK_PROFILE_RECHECKS);
    await advance(SLOW_PROFILE_RECHECK_DELAY_MS * (slowRechecks - 1));
    expect(checkSession).toHaveBeenCalledTimes(MAX_PROFILE_RECHECKS - 1);

    rerender({ isInitializing: true });
    rerender({});
    await advance(SLOW_PROFILE_RECHECK_DELAY_MS * 5);

    expect(checkSession).toHaveBeenCalledTimes(MAX_PROFILE_RECHECKS);
  });

  it.each<[string, SyncInput]>([
    ["a profile from an API that never reports the trial", { isTrialUnavailable: undefined }],
    ["an account whose trial is already known to be unavailable", { isTrialUnavailable: true }],
    ["an account that has not confirmed its email", { emailVerified: false }],
    ["an account with a wallet", { wallet: mock<ApiManagedWalletOutput>() }],
    ["a wallet still being looked up", { isInitializing: true }],
    ["a wallet lookup that failed", { isLookupFailed: true }],
    ["a visitor", { isSignedOut: true }]
  ])("never re-reads the profile for %s", async (_, input) => {
    const { checkSession, advance } = setup(input);

    await advance(PROFILE_RECHECK_DELAY_MS * 3);

    expect(checkSession).not.toHaveBeenCalled();
  });

  it("keeps re-reading through a profile answered without the trial field, once the API has reported it", async () => {
    const { checkSession, advance, rerender } = setup({});
    await advance(PROFILE_RECHECK_DELAY_MS);

    rerender({ isTrialUnavailable: undefined });
    await advance(PROFILE_RECHECK_DELAY_MS * 2);

    expect(checkSession).toHaveBeenCalledTimes(3);
  });

  it("re-reads the profile of an account refused its trial when a later answer loses the trial field", async () => {
    const { checkSession, advance, rerender } = setup({ isTrialUnavailable: true });

    rerender({ isTrialUnavailable: undefined });
    await advance(PROFILE_RECHECK_DELAY_MS);

    expect(checkSession).toHaveBeenCalledTimes(1);
  });

  it("logs the profile error a re-read left behind, once per re-read", async () => {
    const profileError = new Error("profile fetch failed");
    const { advance, rerender, logger } = setup({ profileError });
    expect(logger.error).not.toHaveBeenCalled();

    await advance(PROFILE_RECHECK_DELAY_MS);
    rerender({ profileError });

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith({ event: "TRIAL_AVAILABILITY_PROFILE_RELOAD_FAILED", error: profileError });
  });

  it("logs nothing for a re-read that left no profile error, nor for an error another profile read leaves later", async () => {
    const { advance, rerender, logger } = setup({});

    await advance(PROFILE_RECHECK_DELAY_MS);
    rerender({ wallet: mock<ApiManagedWalletOutput>(), profileError: new Error("unrelated profile failure") });

    expect(logger.error).not.toHaveBeenCalled();
  });

  it("stops re-reading when unmounted", async () => {
    const { checkSession, advance, unmount } = setup({});

    unmount();
    await advance(PROFILE_RECHECK_DELAY_MS * 3);

    expect(checkSession).not.toHaveBeenCalled();
  });

  function setup(input: SyncInput & { isRecheckHeld?: boolean }) {
    vi.useFakeTimers();
    const heldRechecks: Array<() => void> = [];
    const checkSession = vi.fn(() => (input.isRecheckHeld ? new Promise<void>(resolve => heldRechecks.push(resolve)) : Promise.resolve()));
    const logger = mock<LoggerService>();
    const services = mock<ReturnType<typeof DEPENDENCIES.useServices>>({ logger });

    function sync(current: SyncInput) {
      const user: CustomUserProfile | undefined = current.isSignedOut
        ? undefined
        : {
            id: "user-id",
            emailVerified: current.emailVerified ?? true,
            isTrialUnavailable: "isTrialUnavailable" in current ? current.isTrialUnavailable : false
          };
      const useUser: typeof DEPENDENCIES.useUser = () => ({ user, checkSession, error: current.profileError, isLoading: false });
      const useManagedWallet: typeof DEPENDENCIES.useManagedWallet = () =>
        mock<ReturnType<typeof DEPENDENCIES.useManagedWallet>>({
          wallet: current.wallet,
          isInitializing: current.isInitializing ?? false,
          isLookupFailed: current.isLookupFailed ?? false
        });

      return <TrialAvailabilitySync dependencies={{ useUser, useManagedWallet, useServices: () => services }} />;
    }

    const { rerender, unmount } = render(sync(input));

    async function advance(ms: number) {
      for (let remainingMs = ms; remainingMs > 0; remainingMs -= PROFILE_RECHECK_DELAY_MS) {
        await act(async () => await vi.advanceTimersByTimeAsync(Math.min(remainingMs, PROFILE_RECHECK_DELAY_MS)));
      }
    }

    return {
      checkSession,
      logger,
      unmount,
      rerender: (next: SyncInput) => rerender(sync(next)),
      advance,
      settleRecheck: () =>
        act(async () => {
          heldRechecks.splice(0).forEach(resolve => resolve());
          await vi.advanceTimersByTimeAsync(0);
        })
    };
  }
});
