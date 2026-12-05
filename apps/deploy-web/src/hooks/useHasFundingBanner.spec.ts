import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it } from "bun:test";

import { type DEPENDENCIES, useHasFundingBanner } from "./useHasFundingBanner";

import { renderHook } from "@testing-library/react";

describe(useHasFundingBanner.name, () => {
  it("shows for a signed-in, trialing user once the wallet has loaded", () => {
    const { result } = setup({ userId: "user-1", isTrialing: true });

    expect(result.current).toBe(true);
  });

  it("hides when the user is not signed in", () => {
    const { result } = setup({ userId: undefined, isTrialing: true });

    expect(result.current).toBe(false);
  });

  it("hides once the user has funded (no longer trialing)", () => {
    const { result } = setup({ userId: "user-1", isTrialing: false });

    expect(result.current).toBe(false);
  });

  it("hides inside the stripped onboarding deploy funnel (configure page for a first-time user)", () => {
    const { result } = setup({ userId: "user-1", isTrialing: true, isStripped: true });

    expect(result.current).toBe(false);
  });

  function setup(input: { userId?: string; isTrialing: boolean; isStripped?: boolean }) {
    const useUser: typeof DEPENDENCIES.useUser = () =>
      mock<ReturnType<typeof DEPENDENCIES.useUser>>({
        user: input.userId ? mock<NonNullable<ReturnType<typeof DEPENDENCIES.useUser>["user"]>>({ id: input.userId }) : undefined
      });
    const useWallet: typeof DEPENDENCIES.useWallet = () =>
      mock<ReturnType<typeof DEPENDENCIES.useWallet>>({
        isTrialing: input.isTrialing
      });
    const useOnboardingChrome: typeof DEPENDENCIES.useOnboardingChrome = () =>
      mock<ReturnType<typeof DEPENDENCIES.useOnboardingChrome>>({ isStripped: input.isStripped ?? false });

    return renderHook(() => useHasFundingBanner({ useUser, useWallet, useOnboardingChrome }));
  }
});
