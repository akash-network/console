"use client";
import { useCallback } from "react";
import { useAtom, useSetAtom } from "jotai";

import { useServices } from "@src/context/ServicesProvider";
import { useUser } from "@src/hooks/useUser";
import { seenWhatsNewReleasesAtom, shownWhatsNewReleaseAtom, whatsNewViewAtom } from "@src/store/whatsNewStore";
import type { WhatsNewReleaseId } from "./releases";
import { markSeenThrough, newestReleaseOf, releasesNewlySeenThrough } from "./releases";
import { useWhatsNewAudience } from "./useWhatsNewAudience";

export type WhatsNewTrigger = "first_visit" | "account_menu";

export const DEPENDENCIES = { useWhatsNewAudience, useUser };

/** Opens the given release, or the newest one this account can see, and retires every older release with it in this browser and on the account. */
export function useOpenWhatsNew(d: typeof DEPENDENCIES = DEPENDENCIES) {
  const setView = useSetAtom(whatsNewViewAtom);
  const setShownRelease = useSetAtom(shownWhatsNewReleaseAtom);
  const [seenReleases, setSeenReleases] = useAtom(seenWhatsNewReleasesAtom);
  const { analyticsService, api } = useServices();
  const { available } = d.useWhatsNewAudience();
  const { user } = d.useUser();
  const isSignedIn = !!user?.userId;
  const { mutate: markSeenOnAccount } = api.v1.markWhatsNewReleasesSeen.useMutation();

  return useCallback(
    (trigger: WhatsNewTrigger, releaseId: WhatsNewReleaseId | null = newestReleaseOf(available)) => {
      if (!releaseId) return;
      const newlySeenReleaseIds = releasesNewlySeenThrough(releaseId, seenReleases);
      setSeenReleases(seen => markSeenThrough(releaseId, seen));
      setShownRelease(releaseId);
      setView("announcement");
      analyticsService.track("whats_new_opened", { category: "user", release: releaseId, trigger });
      if (isSignedIn && newlySeenReleaseIds.length > 0) markSeenOnAccount({ releaseIds: newlySeenReleaseIds });
    },
    [available, seenReleases, isSignedIn, setSeenReleases, setShownRelease, setView, analyticsService, markSeenOnAccount]
  );
}
