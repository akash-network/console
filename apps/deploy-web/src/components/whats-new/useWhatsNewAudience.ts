"use client";
import { useMemo } from "react";

import { useUser } from "@src/hooks/useUser";
import { useAssistantPrivacyQuery } from "@src/queries/useAssistantQueries";
import { ORGANIZATIONS_RELEASE_ID, ORGANIZATIONS_RELEASED_AT } from "./organizationsRelease";
import type { WhatsNewAudience, WhatsNewReleaseId } from "./releases";
import { SIDEKICK_RELEASE_ID } from "./sidekickRelease";

export const DEPENDENCIES = { useUser, useAssistantPrivacyQuery };

const AVAILABLE_RELEASES: readonly WhatsNewReleaseId[] = [SIDEKICK_RELEASE_ID, ORGANIZATIONS_RELEASE_ID];

/** Waits for every rule before naming the news, so an older release never announces itself ahead of a newer one. */
export function useWhatsNewAudience(d: typeof DEPENDENCIES = DEPENDENCIES): WhatsNewAudience {
  const { user } = d.useUser();
  const privacy = d.useAssistantPrivacyQuery({ enabled: !!user?.userId });
  const accountCreatedAt = user?.createdAt;
  const isSidekickNews = isSidekickNewsTo(privacy);

  return useMemo(() => {
    if (!accountCreatedAt || isSidekickNews === null) return { available: AVAILABLE_RELEASES, news: null };
    const isOrganizationsNews = new Date(accountCreatedAt) < ORGANIZATIONS_RELEASED_AT;
    return { available: AVAILABLE_RELEASES, news: AVAILABLE_RELEASES.filter(id => (id === SIDEKICK_RELEASE_ID ? isSidekickNews : isOrganizationsNews)) };
  }, [accountCreatedAt, isSidekickNews]);
}

/** Agreeing to any version of the consent means they used Sidekick; a consent that fails to load skips the release instead of holding back the others. */
function isSidekickNewsTo(privacy: ReturnType<typeof useAssistantPrivacyQuery>): boolean | null {
  if (privacy.isError) return false;
  if (!privacy.data) return null;
  return privacy.data.consent === null;
}
