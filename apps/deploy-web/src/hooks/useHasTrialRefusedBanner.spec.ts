import { mock } from "@akashnetwork/dev-config/test/mock";
import type { ApiManagedWalletOutput } from "@akashnetwork/http-sdk";
import { describe, expect, it } from "bun:test";

import { type DEPENDENCIES, useHasTrialRefusedBanner } from "./useHasTrialRefusedBanner";

import { renderHook } from "@testing-library/react";

describe(useHasTrialRefusedBanner.name, () => {
  it("shows for a wallet whose free trial was refused", () => {
    const { result } = setup({ wallet: mock<ApiManagedWalletOutput>({ isTrialRefused: true }) });

    expect(result.current).toBe(true);
  });

  it("hides for a wallet whose free trial was not refused", () => {
    const { result } = setup({ wallet: mock<ApiManagedWalletOutput>({ isTrialRefused: false }) });

    expect(result.current).toBe(false);
  });

  it("hides while there is no wallet", () => {
    const { result } = setup({ wallet: undefined });

    expect(result.current).toBe(false);
  });

  it("shows for an account whose free trial is unavailable, which has no wallet", () => {
    const { result } = setup({ wallet: undefined, isTrialUnavailable: true });

    expect(result.current).toBe(true);
  });

  function setup(input: { wallet: ApiManagedWalletOutput | undefined; isTrialUnavailable?: boolean }) {
    const useManagedWallet: typeof DEPENDENCIES.useManagedWallet = () => mock<ReturnType<typeof DEPENDENCIES.useManagedWallet>>({ wallet: input.wallet });
    const useIsTrialUnavailable: typeof DEPENDENCIES.useIsTrialUnavailable = () => input.isTrialUnavailable ?? false;

    return renderHook(() => useHasTrialRefusedBanner({ useManagedWallet, useIsTrialUnavailable }));
  }
});
