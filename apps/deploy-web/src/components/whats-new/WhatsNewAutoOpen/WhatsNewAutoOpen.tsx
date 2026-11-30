"use client";
import { useEffect } from "react";
import { useAtomValue } from "jotai";
import { usePathname } from "next/navigation";

import { useActiveOrganization } from "@src/context/OrganizationProvider/OrganizationProvider";
import { useFlag } from "@src/hooks/useFlag";
import { useIsOnboarded } from "@src/hooks/useIsOnboarded";
import { useUser } from "@src/hooks/useUser";
import { seenWhatsNewReleasesAtom, whatsNewViewAtom } from "@src/store/whatsNewStore";
import { UrlService } from "@src/utils/urlUtils";
import { nextReleaseToAnnounce } from "../releases";
import { useOpenWhatsNew } from "../useOpenWhatsNew";
import { useWhatsNewAudience } from "../useWhatsNewAudience";

export const DEPENDENCIES = { usePathname, useFlag, useActiveOrganization, useIsOnboarded, useWhatsNewAudience, useOpenWhatsNew, useUser };

const ANNOUNCE_AFTER_MS = 1100;

const OPEN_DIALOG_OR_MENU = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="menu"][data-state="open"]';

/** Announces the newest unseen release once, on the home page and only after onboarding, so it never interrupts a task. */
export function WhatsNewAutoOpen({ dependencies: d = DEPENDENCIES }: { dependencies?: typeof DEPENDENCIES }) {
  const pathname: string | null = d.usePathname();
  const homePath = d.useFlag("onboarding_intent_first") ? UrlService.projects() : UrlService.deploymentList();
  const { isLoading: isOrganizationLoading, isError: hasOrganizationFailedToLoad } = d.useActiveOrganization();
  const isOnboarded = d.useIsOnboarded();
  const { news } = d.useWhatsNewAudience();
  const seenInThisBrowser = useAtomValue(seenWhatsNewReleasesAtom);
  const { user } = d.useUser();
  const seenReleases = [...seenInThisBrowser, ...(user?.whatsNewSeenReleaseIds ?? [])];
  const view = useAtomValue(whatsNewViewAtom);
  const openWhatsNew = d.useOpenWhatsNew();
  const isOrganizationKnown = !isOrganizationLoading && !hasOrganizationFailedToLoad;
  const canAnnounce = isOrganizationKnown && isOnboarded && pathname === homePath && !view;
  const releaseToAnnounce = canAnnounce && news ? nextReleaseToAnnounce(news, seenReleases) : null;

  useEffect(
    function announceOnceThePageSettles() {
      if (!releaseToAnnounce) return;
      let timeout: ReturnType<typeof setTimeout>;
      const announceUnlessADialogOrMenuIsOpen = () => {
        if (document.querySelector(OPEN_DIALOG_OR_MENU)) timeout = setTimeout(announceUnlessADialogOrMenuIsOpen, ANNOUNCE_AFTER_MS);
        else openWhatsNew("first_visit", releaseToAnnounce);
      };
      timeout = setTimeout(announceUnlessADialogOrMenuIsOpen, ANNOUNCE_AFTER_MS);
      return function cancelAnnouncement() {
        clearTimeout(timeout);
      };
    },
    [releaseToAnnounce, openWhatsNew]
  );

  return null;
}
