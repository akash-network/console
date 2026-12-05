import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { AffiliateEnrollmentEligibility } from "@src/queries/useAffiliateEligibilityQuery";
import type { AffiliateProfile } from "@src/queries/useAffiliateProfileQuery";
import type { OrganizationOutput } from "@src/types/organization";
import type { DEPENDENCIES } from "./useSettingsNavLinks";
import { useSettingsNavLinks } from "./useSettingsNavLinks";

import { renderHook } from "@testing-library/react";

describe(useSettingsNavLinks.name, () => {
  it("includes every settings item when the affiliate program is off", () => {
    const { links } = setup({});

    expect(links.map(link => link.title)).toEqual(["Billing", "API Keys", "Usage", "Alerts"]);
  });

  it("adds GPU requests last while gpu quote requests are on", () => {
    const { links } = setup({ isGpuQuoteRequestsEnabled: true, pathname: "/gpu-requests" });

    expect(links.map(link => link.title)).toEqual(["Billing", "API Keys", "Usage", "Alerts", "GPU requests"]);
    expect(links[4]).toMatchObject({ url: "/gpu-requests", isActive: true });
    expect(links.filter(link => link.isActive)).toHaveLength(1);
  });

  it("lists Referrals after GPU requests when both are shown", () => {
    const { links } = setup({ isGpuQuoteRequestsEnabled: true, isAffiliateProgramEnabled: true, affiliateProfile: buildAffiliateProfile() });

    expect(links.map(link => link.title)).toEqual(["Billing", "API Keys", "Usage", "Alerts", "GPU requests", "Referrals"]);
  });

  it("marks the item matching the current route as active", () => {
    const { links } = setup({ pathname: "/usage" });

    expect(links.find(link => link.title === "Usage")?.isActive).toBe(true);
    expect(links.find(link => link.title === "Billing")?.isActive).toBe(false);
  });

  it("marks Billing active on the billing route", () => {
    const { links } = setup({ pathname: "/billing" });

    expect(links.find(link => link.title === "Billing")?.isActive).toBe(true);
  });

  it.each([
    { pathname: "/billing", active: "Billing" },
    { pathname: "/user/api-keys", active: "API Keys" },
    { pathname: "/usage", active: "Usage" },
    { pathname: "/alerts", active: "Alerts" }
  ])("marks only $active active on $pathname", ({ pathname, active }) => {
    const { links } = setup({ pathname });

    expect(links.filter(link => link.isActive).map(link => link.title)).toEqual([active]);
  });

  it("treats sub-routes as active", () => {
    const { links } = setup({ pathname: "/alerts/notification-channels/new" });

    expect(links.find(link => link.title === "Alerts")?.isActive).toBe(true);
  });

  it("lists the personal organization's items", () => {
    const { links } = setup({ organization: { type: "personal", role: "owner" } });

    expect(links.map(link => link.title)).toEqual(["Billing", "API Keys", "Usage", "Alerts"]);
  });

  it("adds General first and Members after it for a team organization", () => {
    const { links } = setup({ organization: { type: "team", role: "owner" }, pathname: "/members" });

    expect(links.map(link => link.title)).toEqual(["General", "Members", "Billing", "API Keys", "Usage", "Alerts"]);
    expect(links[0]).toMatchObject({ url: "/organization", isActive: false });
    expect(links[1]).toMatchObject({ url: "/members", isActive: true });
  });

  it("marks General active on the organization settings route", () => {
    const { links } = setup({ organization: { type: "team", role: "member" }, pathname: "/organization" });

    expect(links.filter(link => link.isActive).map(link => link.title)).toEqual(["General"]);
  });

  it.each(["member", "viewer"] as const)("hides Billing and Usage from a %s", role => {
    const { links } = setup({ organization: { type: "team", role } });

    expect(links.map(link => link.title)).toEqual(["General", "Members", "API Keys", "Alerts"]);
  });

  it.each(["admin", "billing"] as const)("keeps Billing and Usage for an %s", role => {
    const { links } = setup({ organization: { type: "team", role } });

    expect(links.map(link => link.title)).toEqual(["General", "Members", "Billing", "API Keys", "Usage", "Alerts"]);
  });

  it("keeps every item until the active organization is known", () => {
    const { links } = setup({});

    expect(links.map(link => link.title)).toEqual(["Billing", "API Keys", "Usage", "Alerts"]);
  });

  it("keeps Referrals for an affiliate whose active team hides billing from them", () => {
    const { links } = setup({
      organization: { type: "team", role: "member" },
      isAffiliateProgramEnabled: true,
      affiliateProfile: buildAffiliateProfile()
    });

    expect(links.map(link => link.title)).toEqual(["General", "Members", "API Keys", "Alerts", "Referrals"]);
  });

  it("excludes Referrals when the flag is on but the caller has no affiliate profile", () => {
    const { links } = setup({ isAffiliateProgramEnabled: true, affiliateProfile: null });

    expect(links.map(link => link.title)).not.toContain("Referrals");
  });

  it("excludes Referrals when the flag is on but the caller is not signed in", () => {
    const { links } = setup({ isAffiliateProgramEnabled: true, isSignedIn: false });

    expect(links.map(link => link.title)).not.toContain("Referrals");
  });

  it("excludes Referrals when the caller has a profile but the flag is off", () => {
    const { links } = setup({ isAffiliateProgramEnabled: false, affiliateProfile: buildAffiliateProfile() });

    expect(links.map(link => link.title)).not.toContain("Referrals");
  });

  it("includes Referrals when the flag is on and the caller has an affiliate profile", () => {
    const { links } = setup({ isAffiliateProgramEnabled: true, affiliateProfile: buildAffiliateProfile() });

    expect(links.map(link => link.title)).toEqual(["Billing", "API Keys", "Usage", "Alerts", "Referrals"]);
  });

  it("marks Referrals active on the referrals route", () => {
    const { links } = setup({ pathname: "/referrals", isAffiliateProgramEnabled: true, affiliateProfile: buildAffiliateProfile() });

    expect(links.filter(link => link.isActive).map(link => link.title)).toEqual(["Referrals"]);
  });

  it("does not mark Referrals active on an unrelated route", () => {
    const { links } = setup({ pathname: "/billing", isAffiliateProgramEnabled: true, affiliateProfile: buildAffiliateProfile() });

    expect(links.filter(link => link.isActive).map(link => link.title)).toEqual(["Billing"]);
  });

  it("includes Referrals for an eligible non-affiliate while open enrollment is on", () => {
    const { links } = setup({ isAffiliateProgramEnabled: true, isOpenEnrollmentEnabled: true, affiliateProfile: null, isEligibleToJoin: true });

    expect(links.map(link => link.title)).toContain("Referrals");
  });

  it("excludes Referrals for an eligible non-affiliate while open enrollment is off", () => {
    const { links } = setup({ isAffiliateProgramEnabled: true, isOpenEnrollmentEnabled: false, affiliateProfile: null, isEligibleToJoin: true });

    expect(links.map(link => link.title)).not.toContain("Referrals");
  });

  it("excludes Referrals for an ineligible non-affiliate while open enrollment is on", () => {
    const { links } = setup({ isAffiliateProgramEnabled: true, isOpenEnrollmentEnabled: true, affiliateProfile: null, isEligibleToJoin: false });

    expect(links.map(link => link.title)).not.toContain("Referrals");
  });

  it("excludes Referrals for an eligible non-affiliate when the affiliate program itself is off", () => {
    const { links } = setup({ isAffiliateProgramEnabled: false, isOpenEnrollmentEnabled: true, affiliateProfile: null, isEligibleToJoin: true });

    expect(links.map(link => link.title)).not.toContain("Referrals");
  });

  it.each([
    { name: "the profile is still loading", hasProfile: undefined, enabled: false },
    { name: "the caller has a profile", hasProfile: true, enabled: false },
    { name: "the profile came back empty", hasProfile: false, enabled: true }
  ])("enables the eligibility query only when the profile is empty: $name", ({ hasProfile, enabled }) => {
    const { useAffiliateEligibilityQuery } = setup({
      isAffiliateProgramEnabled: true,
      isOpenEnrollmentEnabled: true,
      affiliateProfile: hasProfile ? buildAffiliateProfile() : null,
      isSignedIn: hasProfile !== undefined
    });

    expect(useAffiliateEligibilityQuery).toHaveBeenCalledWith({ enabled });
  });

  it("never enables the eligibility query while open enrollment is off", () => {
    const { useAffiliateEligibilityQuery } = setup({ isAffiliateProgramEnabled: true, isOpenEnrollmentEnabled: false, affiliateProfile: null });

    expect(useAffiliateEligibilityQuery).toHaveBeenCalledWith({ enabled: false });
  });

  it("checks the affiliate_program flag and enables the profile query only when it is on", () => {
    const { useFlag, useAffiliateProfileQuery } = setup({ isAffiliateProgramEnabled: true, affiliateProfile: buildAffiliateProfile() });

    expect(useFlag).toHaveBeenCalledWith("affiliate_program");
    expect(useAffiliateProfileQuery).toHaveBeenCalledWith({ enabled: true });
  });

  it("disables the profile query when the flag is off", () => {
    const { useAffiliateProfileQuery } = setup({ isAffiliateProgramEnabled: false });

    expect(useAffiliateProfileQuery).toHaveBeenCalledWith({ enabled: false });
  });

  it("offers GPU alerts when only gpu availability alerts are on", () => {
    const { links } = setup({ isGpuAlertsEnabled: true, pathname: "/gpu-requests" });

    expect(links.at(-1)).toMatchObject({ title: "GPU alerts", url: "/gpu-requests", isActive: true });
  });

  function buildAffiliateProfile(): AffiliateProfile {
    return {
      code: "friendcode",
      terms: {
        commissionPercent: 5,
        commissionMonths: 12,
        referralTrialCreditsUsd: 5,
        commissionHoldDays: 30,
        firstPurchaseBonusUsd: 5,
        firstPurchaseBonusMinPaymentUsd: 20,
        firstPurchaseBonusMinUsageUsd: 20
      },
      stats: { signups: 0, payingUsers: 0, totalCommissionUsd: 0, monthCommissionUsd: 0, creditedUsd: 0, onHoldUsd: 0, nextRelease: null },
      commissions: []
    };
  }

  function setup(input: {
    pathname?: string;
    isAffiliateProgramEnabled?: boolean;
    isGpuQuoteRequestsEnabled?: boolean;
    isGpuAlertsEnabled?: boolean;
    organization?: Pick<OrganizationOutput, "type" | "role">;
    affiliateProfile?: AffiliateProfile | null;
    isSignedIn?: boolean;
    isOpenEnrollmentEnabled?: boolean;
    isEligibleToJoin?: boolean;
  }) {
    const enabledFlags = {
      affiliate_program: input.isAffiliateProgramEnabled ?? false,
      gpu_quote_requests: input.isGpuQuoteRequestsEnabled ?? false,
      affiliate_open_enrollment: input.isOpenEnrollmentEnabled ?? false,
      gpu_availability_alerts: input.isGpuAlertsEnabled ?? false
    };
    const useFlag = vi.fn<typeof DEPENDENCIES.useFlag>(flag => enabledFlags[flag as keyof typeof enabledFlags] ?? false);
    const useAffiliateProfileQuery = vi.fn<typeof DEPENDENCIES.useAffiliateProfileQuery>(() =>
      Object.assign(mock<ReturnType<typeof DEPENDENCIES.useAffiliateProfileQuery>>(), {
        data: input.isSignedIn === false ? undefined : (input.affiliateProfile ?? null)
      })
    );
    const useAffiliateEligibilityQuery = vi.fn<typeof DEPENDENCIES.useAffiliateEligibilityQuery>(() =>
      Object.assign(mock<ReturnType<typeof DEPENDENCIES.useAffiliateEligibilityQuery>>(), {
        data: input.isEligibleToJoin === undefined ? undefined : mock<AffiliateEnrollmentEligibility>({ eligible: input.isEligibleToJoin })
      })
    );
    const dependencies: typeof DEPENDENCIES = {
      usePathname: () => input.pathname ?? "/",
      useFlag,
      useActiveOrganization: () =>
        mock<ReturnType<typeof DEPENDENCIES.useActiveOrganization>>({
          activeOrganization: input.organization ? mock<OrganizationOutput>({ id: "org-1", ...input.organization }) : undefined
        }),
      useAffiliateProfileQuery,
      useAffiliateEligibilityQuery
    };

    const links = renderHook(() => useSettingsNavLinks({ dependencies })).result.current;

    return { links, useFlag, useAffiliateProfileQuery, useAffiliateEligibilityQuery };
  }
});
