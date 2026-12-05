import { describe, expect, it } from "bun:test";

import type { FeatureFlag } from "@src/types/feature-flags";
import { useTrialGate } from "./useTrialGate";

import { renderHook } from "@testing-library/react";
import { buildWallet } from "@tests/seeders";

describe("useTrialGate", () => {
  it("restricts while the user is trialing", () => {
    const { result } = setup({ isTrialing: true, hasWallet: true });
    expect(result.current.isRestricted).toBe(true);
  });

  it("restricts while the wallet is not ready", () => {
    const { result } = setup({ isTrialing: false, hasWallet: false });
    expect(result.current.isRestricted).toBe(true);
  });

  it("does not restrict a ready, non-trial wallet", () => {
    const { result } = setup({ isTrialing: false, hasWallet: true });
    expect(result.current.isRestricted).toBe(false);
  });

  it("locks every GPU while the trial GPU flag is on and the user is restricted", () => {
    expect(setup({ isTrialing: true, hasWallet: true, isTrialGpuDisabled: true }).result.current.isGpuLocked).toBe(true);
    expect(setup({ isTrialing: false, hasWallet: false, isTrialGpuDisabled: true }).result.current.isGpuLocked).toBe(true);
  });

  it("leaves GPUs unlocked for a paying wallet while the trial GPU flag is on", () => {
    expect(setup({ isTrialing: false, hasWallet: true, isTrialGpuDisabled: true }).result.current.isGpuLocked).toBe(false);
  });

  it("leaves GPUs unlocked for a trial while the trial GPU flag is off", () => {
    expect(setup({ isTrialing: true, hasWallet: true, isTrialGpuDisabled: false }).result.current.isGpuLocked).toBe(false);
  });

  it("reports wallet readiness from hasWallet", () => {
    expect(setup({ isTrialing: true, hasWallet: true }).result.current.isWalletReady).toBe(true);
    expect(setup({ isTrialing: true, hasWallet: false }).result.current.isWalletReady).toBe(false);
  });

  function setup(input: { isTrialing: boolean; hasWallet: boolean; isTrialGpuDisabled?: boolean }) {
    const useWallet = () => buildWallet({ isTrialing: input.isTrialing, hasWallet: input.hasWallet });
    const useFlag = (flag: FeatureFlag) => flag === "trial_gpu_disabled" && !!input.isTrialGpuDisabled;
    return renderHook(() => useTrialGate({ useWallet, useFlag }));
  }
});
