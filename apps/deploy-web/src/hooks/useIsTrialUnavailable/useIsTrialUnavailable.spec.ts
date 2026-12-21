import { mock } from "@akashnetwork/dev-config/test/mock";
import type { ApiManagedWalletOutput } from "@akashnetwork/http-sdk";
import { describe, expect, it } from "bun:test";

import type { CustomUserProfile } from "@src/types/user";
import { type DEPENDENCIES, useIsTrialUnavailable } from "./useIsTrialUnavailable";

import { renderHook } from "@testing-library/react";

describe(useIsTrialUnavailable.name, () => {
  it("answers yes for an account refused its trial that has no wallet", () => {
    const { result } = setup({ isTrialUnavailable: true });

    expect(result.current).toBe(true);
  });

  it("answers no for an account with a normal trial, before and after its wallet is activated", () => {
    const awaitingActivation = setup({ isTrialUnavailable: false });
    const activated = setup({ isTrialUnavailable: false, wallet: mock<ApiManagedWalletOutput>() });

    expect(awaitingActivation.result.current).toBe(false);
    expect(activated.result.current).toBe(false);
  });

  it("answers no for a profile from an API that does not report the trial", () => {
    const { result } = setup({ isTrialUnavailable: undefined });

    expect(result.current).toBe(false);
  });

  it("answers no once the account has a wallet, even with a profile that still says the trial is unavailable", () => {
    const { result } = setup({ isTrialUnavailable: true, wallet: mock<ApiManagedWalletOutput>() });

    expect(result.current).toBe(false);
  });

  it("answers no while the wallet is still being looked up", () => {
    const { result } = setup({ isTrialUnavailable: true, isInitializing: true });

    expect(result.current).toBe(false);
  });

  it("answers no when the wallet lookup failed", () => {
    const { result } = setup({ isTrialUnavailable: true, isLookupFailed: true });

    expect(result.current).toBe(false);
  });

  it("answers no for a visitor", () => {
    const { result } = setup({ isSignedOut: true });

    expect(result.current).toBe(false);
  });

  function setup(input: {
    isTrialUnavailable?: boolean;
    wallet?: ApiManagedWalletOutput;
    isInitializing?: boolean;
    isLookupFailed?: boolean;
    isSignedOut?: boolean;
  }) {
    const user: CustomUserProfile | undefined = input.isSignedOut ? undefined : { id: "user-id", isTrialUnavailable: input.isTrialUnavailable };
    const useUser: typeof DEPENDENCIES.useUser = () => mock<ReturnType<typeof DEPENDENCIES.useUser>>({ user });
    const useManagedWallet: typeof DEPENDENCIES.useManagedWallet = () =>
      mock<ReturnType<typeof DEPENDENCIES.useManagedWallet>>({
        wallet: input.wallet,
        isInitializing: input.isInitializing ?? false,
        isLookupFailed: input.isLookupFailed ?? false
      });

    return renderHook(() => useIsTrialUnavailable({ dependencies: { useUser, useManagedWallet } }));
  }
});
