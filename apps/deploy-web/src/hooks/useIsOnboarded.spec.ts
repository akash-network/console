import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it } from "bun:test";

import type { DEPENDENCIES } from "@src/hooks/useIsOnboarded";
import { useIsOnboarded } from "@src/hooks/useIsOnboarded";
import type { OrganizationOutput } from "@src/types/organization";
import type { AccountStatus } from "@src/types/user";

import { renderHook } from "@testing-library/react";

describe(useIsOnboarded.name, () => {
  it("returns true when the managed wallet has at least one lease", () => {
    const { result } = setup({ hasWallet: true, address: "akash1abc", hasLease: true });

    expect(result.current).toBe(true);
  });

  it("returns false when the managed wallet has no lease and onboarding was not skipped", () => {
    const { result } = setup({ hasWallet: true, address: "akash1abc", hasLease: false });

    expect(result.current).toBe(false);
  });

  it("returns false when the wallet has no address yet", () => {
    const { result } = setup({ hasWallet: true, address: "", hasLease: true });

    expect(result.current).toBe(false);
  });

  it("returns false when there is no managed wallet and onboarding was not skipped", () => {
    const { result } = setup({ hasWallet: false });

    expect(result.current).toBe(false);
  });

  it("returns true when onboarding was explicitly skipped even without a lease", () => {
    const { result } = setup({ hasWallet: false, onboardingSkippedAt: "2026-07-30T00:00:00Z" });

    expect(result.current).toBe(true);
  });

  it("returns true in a team organization even without a lease", () => {
    const { result } = setup({ hasWallet: true, address: "akash1team", hasLease: false, organizationType: "team" });

    expect(result.current).toBe(true);
  });

  it.each(["suspended", "terminated"] as const)("returns true for a %s account so it is never sent into onboarding", accountStatus => {
    const { result } = setup({ hasWallet: false, accountStatus });

    expect(result.current).toBe(true);
  });

  it("returns false for an active account without a lease", () => {
    const { result } = setup({ hasWallet: false, accountStatus: "active" });

    expect(result.current).toBe(false);
  });

  it("returns false in a personal organization without a lease", () => {
    const { result } = setup({ hasWallet: true, address: "akash1abc", hasLease: false, organizationType: "personal" });

    expect(result.current).toBe(false);
  });

  function setup(input?: {
    hasWallet?: boolean;
    address?: string;
    hasLease?: boolean;
    onboardingSkippedAt?: string | null;
    organizationType?: "personal" | "team";
    accountStatus?: AccountStatus;
  }) {
    const useWallet: typeof DEPENDENCIES.useWallet = () =>
      mock<ReturnType<typeof DEPENDENCIES.useWallet>>({
        address: input?.address ?? "akash1abc",
        hasWallet: input?.hasWallet ?? false
      });
    const useUser: typeof DEPENDENCIES.useUser = () =>
      mock<ReturnType<typeof DEPENDENCIES.useUser>>({
        user: { onboardingSkippedAt: input?.onboardingSkippedAt ?? null, accountStatus: input?.accountStatus }
      });
    const useLeaseExistenceQuery: typeof DEPENDENCIES.useLeaseExistenceQuery = () =>
      mock<ReturnType<typeof DEPENDENCIES.useLeaseExistenceQuery>>({ data: input?.hasLease ?? false });

    const useActiveOrganization: typeof DEPENDENCIES.useActiveOrganization = () =>
      mock<ReturnType<typeof DEPENDENCIES.useActiveOrganization>>({
        activeOrganization: input?.organizationType ? mock<OrganizationOutput>({ type: input.organizationType }) : undefined
      });

    return renderHook(() => useIsOnboarded({ useWallet, useUser, useLeaseExistenceQuery, useActiveOrganization }));
  }
});
