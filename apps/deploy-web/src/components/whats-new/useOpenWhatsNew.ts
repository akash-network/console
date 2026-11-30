"use client";
import { useCallback } from "react";
import { useSetAtom } from "jotai";

import { useServices } from "@src/context/ServicesProvider";
import { seenWhatsNewReleasesAtom, shownWhatsNewReleaseAtom, whatsNewViewAtom } from "@src/store/whatsNewStore";
import type { WhatsNewReleaseId } from "./releases";
import { markSeenThrough, newestReleaseOf } from "./releases";
import { useWhatsNewAudience } from "./useWhatsNewAudience";

export type WhatsNewTrigger = "first_visit" | "account_menu";

export const DEPENDENCIES = { useWhatsNewAudience };

/** Opens the given release, or the newest one this account can see, and retires every older release with it. */
export function useOpenWhatsNew(d: typeof DEPENDENCIES = DEPENDENCIES) {
  const setView = useSetAtom(whatsNewViewAtom);
  const setShownRelease = useSetAtom(shownWhatsNewReleaseAtom);
  const setSeenReleases = useSetAtom(seenWhatsNewReleasesAtom);
  const { analyticsService } = useServices();
  const { available } = d.useWhatsNewAudience();

  return useCallback(
    (trigger: WhatsNewTrigger, releaseId: WhatsNewReleaseId | null = newestReleaseOf(available)) => {
      if (!releaseId) return;
      setSeenReleases(seen => markSeenThrough(releaseId, seen));
      setShownRelease(releaseId);
      setView("announcement");
      analyticsService.track("whats_new_opened", { category: "user", release: releaseId, trigger });
    },
    [available, setSeenReleases, setShownRelease, setView, analyticsService]
  );
}
