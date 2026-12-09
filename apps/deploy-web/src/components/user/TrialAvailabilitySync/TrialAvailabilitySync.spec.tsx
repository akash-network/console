import type { ApiManagedWalletOutput } from "@akashnetwork/http-sdk";
import type { LoggerService } from "@akashnetwork/logging";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { CustomUserProfile } from "@src/types/user";
import { type DEPENDENCIES, MAX_PROFILE_RECHECKS, PROFILE_RECHECK_INTERVAL_MS, TrialAvailabilitySync } from "./TrialAvailabilitySync";

import { act, render } from "@testing-library/react";

type SyncInput = {
  emailVerified?: boolean;
  isTrialUnavailable?: boolean;
  wallet?: ApiManagedWalletOutput;
  isInitializing?: boolean;
  isLookupFailed?: boolean;
  isSignedOut?: boolean;
  checkSession?: () => Promise<void>;
};

describe(TrialAvailabilitySync.name, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("re-reads the profile at each interval while a verified account has neither a wallet nor a refused trial", async () => {
    const { checkSession, advance } = setup({});

    await advance(PROFILE_RECHECK_INTERVAL_MS - 1);
    expect(checkSession).not.toHaveBeenCalled();

    await advance(1);
    expect(checkSession).toHaveBeenCalledTimes(1);

    await advance(PROFILE_RECHECK_INTERVAL_MS);
    expect(checkSession).toHaveBeenCalledTimes(2);
  });

  it("stops once the profile says the trial is unavailable", async () => {
    const { checkSession, advance, rerender } = setup({});
    await advance(PROFILE_RECHECK_INTERVAL_MS);

    rerender({ isTrialUnavailable: true });
    await advance(PROFILE_RECHECK_INTERVAL_MS * 3);

    expect(checkSession).toHaveBeenCalledTimes(1);
  });

  it("stops once the wallet shows up", async () => {
    const { checkSession, advance, rerender } = setup({});
    await advance(PROFILE_RECHECK_INTERVAL_MS);

    rerender({ wallet: mock<ApiManagedWalletOutput>() });
    await advance(PROFILE_RECHECK_INTERVAL_MS * 3);

    expect(checkSession).toHaveBeenCalledTimes(1);
  });

  it("gives up after the maximum number of re-reads, even across re-renders", async () => {
    const { checkSession, advance, rerender } = setup({});

    await advance(PROFILE_RECHECK_INTERVAL_MS * (MAX_PROFILE_RECHECKS - 1));
    rerender({ isInitializing: true });
    rerender({});
    await advance(PROFILE_RECHECK_INTERVAL_MS * 5);

    expect(checkSession).toHaveBeenCalledTimes(MAX_PROFILE_RECHECKS);
  });

  it.each<[string, SyncInput]>([
    ["a profile from an API that does not report the trial", { isTrialUnavailable: undefined }],
    ["an account whose trial is already known to be unavailable", { isTrialUnavailable: true }],
    ["an account that has not confirmed its email", { emailVerified: false }],
    ["an account with a wallet", { wallet: mock<ApiManagedWalletOutput>() }],
    ["a wallet still being looked up", { isInitializing: true }],
    ["a wallet lookup that failed", { isLookupFailed: true }],
    ["a visitor", { isSignedOut: true }]
  ])("never re-reads the profile for %s", async (_, input) => {
    const { checkSession, advance } = setup({ isTrialUnavailable: false, ...input });

    await advance(PROFILE_RECHECK_INTERVAL_MS * 3);

    expect(checkSession).not.toHaveBeenCalled();
  });

  it("logs a failed re-read and keeps trying", async () => {
    const error = new Error("network down");
    const { checkSession, advance, logger } = setup({ checkSession: vi.fn().mockRejectedValue(error) });

    await advance(PROFILE_RECHECK_INTERVAL_MS * 2);

    expect(logger.error).toHaveBeenCalledWith({ event: "TRIAL_AVAILABILITY_PROFILE_RELOAD_FAILED", error });
    expect(checkSession).toHaveBeenCalledTimes(2);
  });

  it("stops re-reading when unmounted", async () => {
    const { checkSession, advance, unmount } = setup({});

    unmount();
    await advance(PROFILE_RECHECK_INTERVAL_MS * 3);

    expect(checkSession).not.toHaveBeenCalled();
  });

  function setup(input: SyncInput) {
    vi.useFakeTimers();
    const checkSession = vi.fn(input.checkSession ?? (async () => undefined));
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
      const useUser: typeof DEPENDENCIES.useUser = () => mock<ReturnType<typeof DEPENDENCIES.useUser>>({ user, checkSession });
      const useManagedWallet: typeof DEPENDENCIES.useManagedWallet = () =>
        mock<ReturnType<typeof DEPENDENCIES.useManagedWallet>>({
          wallet: current.wallet,
          isInitializing: current.isInitializing ?? false,
          isLookupFailed: current.isLookupFailed ?? false
        });

      return <TrialAvailabilitySync dependencies={{ useUser, useManagedWallet, useServices: () => services }} />;
    }

    const { rerender, unmount } = render(sync(input));

    return {
      checkSession,
      logger,
      unmount,
      rerender: (next: SyncInput) => rerender(sync(next)),
      advance: (ms: number) => act(async () => await vi.advanceTimersByTimeAsync(ms))
    };
  }
});
