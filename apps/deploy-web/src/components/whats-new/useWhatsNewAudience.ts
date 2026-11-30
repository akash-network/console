"use client";
import { useMemo } from "react";

import { useUser } from "@src/hooks/useUser";
import { ORGANIZATIONS_RELEASE_ID, ORGANIZATIONS_RELEASED_AT } from "./organizationsRelease";
import type { WhatsNewAudience, WhatsNewReleaseId } from "./releases";

export const DEPENDENCIES = { useUser };

const AVAILABLE_RELEASES: readonly WhatsNewReleaseId[] = [ORGANIZATIONS_RELEASE_ID];

/** Waits for every rule before naming the news, so an older release never announces itself ahead of a newer one. */
export function useWhatsNewAudience(d: typeof DEPENDENCIES = DEPENDENCIES): WhatsNewAudience {
  const { user } = d.useUser();
  const accountCreatedAt = user?.createdAt;

  return useMemo(() => {
    if (!accountCreatedAt) return { available: AVAILABLE_RELEASES, news: null };
    const isOrganizationsNews = new Date(accountCreatedAt) < ORGANIZATIONS_RELEASED_AT;
    return { available: AVAILABLE_RELEASES, news: isOrganizationsNews ? [ORGANIZATIONS_RELEASE_ID] : [] };
  }, [accountCreatedAt]);
}
