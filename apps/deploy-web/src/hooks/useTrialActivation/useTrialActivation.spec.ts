import type { ApiManagedWalletOutput } from "@akashnetwork/http-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { CustomUserProfile } from "@src/types/user";
import { type DEPENDENCIES, SLOW_TRIAL_ACTIVATION_MS, useTrialActivation } from "./useTrialActivation";

import { act, renderHook } from "@testing-library/react";

type ActivationInput = {
  user?: Partial<CustomUserProfile>;
  isSignedOut?: boolean;
  wallet?: ApiManagedWalletOutput;
  isInitializing?: boolean;
  isLookupFailed?: boolean;
};

describe(useTrialActivation.name, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports a verified account with neither a wallet nor a refusal as activating", () => {
    const { result } = setup({});

    expect(result.current).toEqual({ isActivating: true, isSlow: false });
  });

  it.each<[string, ActivationInput]>([
    ["a visitor", { isSignedOut: true }],
    ["a profile without an account", { user: { userId: undefined } }],
    ["an account that has not confirmed its email", { user: { emailVerified: false } }],
    ["an account refused its trial", { user: { isTrialUnavailable: true } }],
    ["a suspended account", { user: { accountStatus: "suspended" } }],
    ["a terminated account", { user: { accountStatus: "terminated" } }],
    ["an account with a wallet", { wallet: mock<ApiManagedWalletOutput>() }],
    ["a wallet still being looked up", { isInitializing: true }],
    ["a wallet lookup that failed", { isLookupFailed: true }]
  ])("reports %s as not activating, however long it lasts", (_, input) => {
    const { result, advance } = setup(input);

    advance(SLOW_TRIAL_ACTIVATION_MS);

    expect(result.current).toEqual({ isActivating: false, isSlow: false });
  });

  it("turns slow once the activation has taken a minute", () => {
    const { result, advance } = setup({});

    advance(SLOW_TRIAL_ACTIVATION_MS - 1);
    expect(result.current.isSlow).toBe(false);

    advance(1);
    expect(result.current).toEqual({ isActivating: true, isSlow: true });
  });

  it("stops being slow once the wallet shows up", () => {
    const { result, advance, update } = setup({});
    advance(SLOW_TRIAL_ACTIVATION_MS);

    update({ wallet: mock<ApiManagedWalletOutput>() });

    expect(result.current).toEqual({ isActivating: false, isSlow: false });
  });

  it("waits a whole minute again after an activation that was interrupted", () => {
    const { result, advance, update } = setup({});
    advance(SLOW_TRIAL_ACTIVATION_MS);

    update({ isInitializing: true });
    update({});

    expect(result.current).toEqual({ isActivating: true, isSlow: false });
  });

  function setup(initial: ActivationInput) {
    vi.useFakeTimers();
    let input = initial;
    const useUser: typeof DEPENDENCIES.useUser = () =>
      mock<ReturnType<typeof DEPENDENCIES.useUser>>({
        user: input.isSignedOut ? undefined : { userId: "auth0|user", emailVerified: true, accountStatus: "active", isTrialUnavailable: false, ...input.user }
      });
    const useManagedWallet: typeof DEPENDENCIES.useManagedWallet = () =>
      mock<ReturnType<typeof DEPENDENCIES.useManagedWallet>>({
        wallet: input.wallet,
        isInitializing: input.isInitializing ?? false,
        isLookupFailed: input.isLookupFailed ?? false
      });

    const { result, rerender } = renderHook(() => useTrialActivation({ dependencies: { useUser, useManagedWallet } }));

    return {
      result,
      advance: (ms: number) => act(() => void vi.advanceTimersByTime(ms)),
      update: (next: ActivationInput) => {
        input = next;
        rerender();
      }
    };
  }
});
