"use client";
import type { ComponentType } from "react";
import { CalendarClock, ChartColumnIncreasing, Cpu, CreditCard, Gift, KeyRound, MessageSquareWarning, Settings, Users } from "lucide-react";
import { usePathname } from "next/navigation";

import { canViewBillingAndUsage, hasGeneralSettingsPage, hasMembersPage } from "@src/components/organizations/organizationAccess";
import { useActiveOrganization } from "@src/context/OrganizationProvider/OrganizationProvider";
import { useFlag } from "@src/hooks/useFlag";
import { useAffiliateEligibilityQuery } from "@src/queries/useAffiliateEligibilityQuery";
import { useAffiliateProfileQuery } from "@src/queries/useAffiliateProfileQuery";
import { useTeamReservationsQuery } from "@src/queries/useTeamReservationsQuery";
import { isRouteActive } from "@src/utils/isRouteActive";
import { UrlService } from "@src/utils/urlUtils";

export type SettingsNavLink = {
  title: string;
  url: string;
  isActive: boolean;
  icon: ComponentType<{ className?: string }>;
};

export const DEPENDENCIES = { usePathname, useFlag, useActiveOrganization, useAffiliateProfileQuery, useAffiliateEligibilityQuery, useTeamReservationsQuery };

/**
 * Single source of truth for the settings navigation items, shared by the top-nav Settings dropdown
 * and the settings sidebar so both stay in sync (including active state).
 */
export function useSettingsNavLinks({ dependencies: d = DEPENDENCIES }: { dependencies?: typeof DEPENDENCIES } = {}): SettingsNavLink[] {
  const pathname = d.usePathname();
  const { activeOrganization } = d.useActiveOrganization();
  const isOpenEnrollmentEnabled = d.useFlag("affiliate_open_enrollment");
  const { data: affiliateProfile } = d.useAffiliateProfileQuery();
  const { data: eligibility } = d.useAffiliateEligibilityQuery({
    enabled: isOpenEnrollmentEnabled && affiliateProfile === null
  });
  const { data: reservations } = d.useTeamReservationsQuery();
  const showsReservation = activeOrganization?.type === "team" && !!reservations?.length;
  const showsGeneral = !!activeOrganization && hasGeneralSettingsPage(activeOrganization.type);
  const showsMembers = !!activeOrganization && hasMembersPage(activeOrganization.type);
  const showsBillingAndUsage = !activeOrganization || canViewBillingAndUsage(activeOrganization.role);
  const canJoinAffiliateProgram = isOpenEnrollmentEnabled && !!eligibility?.eligible;
  const showsReferrals = !!affiliateProfile || canJoinAffiliateProgram;

  return [
    ...(showsGeneral ? [{ title: "General", url: UrlService.organizationSettings(), isActive: isRouteActive(pathname, "/organization"), icon: Settings }] : []),
    ...(showsMembers ? [{ title: "Members", url: UrlService.members(), isActive: isRouteActive(pathname, "/members"), icon: Users }] : []),
    ...(showsReservation
      ? [{ title: "Reservation", url: UrlService.reservation(), isActive: isRouteActive(pathname, "/reservation"), icon: CalendarClock }]
      : []),
    ...(showsBillingAndUsage ? [{ title: "Billing", url: UrlService.billing(), isActive: isRouteActive(pathname, "/billing"), icon: CreditCard }] : []),
    { title: "API Keys", url: UrlService.userApiKeys(), isActive: isRouteActive(pathname, "/user/api-keys"), icon: KeyRound },
    ...(showsBillingAndUsage ? [{ title: "Usage", url: UrlService.usage(), isActive: isRouteActive(pathname, "/usage"), icon: ChartColumnIncreasing }] : []),
    { title: "Alerts", url: UrlService.alerts(), isActive: isRouteActive(pathname, "/alerts"), icon: MessageSquareWarning },
    { title: "GPU requests", url: UrlService.gpuRequests(), isActive: isRouteActive(pathname, "/gpu-requests"), icon: Cpu },
    ...(showsReferrals ? [{ title: "Referrals", url: UrlService.referrals(), isActive: isRouteActive(pathname, "/referrals"), icon: Gift }] : [])
  ];
}
