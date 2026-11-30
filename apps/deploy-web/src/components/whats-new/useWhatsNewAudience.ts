"use client";
import { useMemo } from "react";

import { useFlag } from "@src/hooks/useFlag";
import { useUser } from "@src/hooks/useUser";
import { useAssistantPrivacyQuery } from "@src/queries/useAssistantQueries";
import { ORGANIZATIONS_RELEASE_ID, ORGANIZATIONS_RELEASED_AT } from "./organizationsRelease";
import type { WhatsNewAudience, WhatsNewReleaseId } from "./releases";
import { SIDEKICK_RELEASE_ID } from "./sidekickRelease";

export const DEPENDENCIES = { useUser, useFlag, useAssistantPrivacyQuery };

const WITH_SIDEKICK: readonly WhatsNewReleaseId[] = [SIDEKICK_RELEASE_ID, ORGANIZATIONS_RELEASE_ID];
const WITHOUT_SIDEKICK: readonly WhatsNewReleaseId[] = [ORGANIZATIONS_RELEASE_ID];

/** Waits for every rule before naming the news, so an older release never announces itself ahead of a newer one. */
export function useWhatsNewAudience(d: typeof DEPENDENCIES = DEPENDENCIES): WhatsNewAudience {
  const { user } = d.useUser();
  const hasSidekick = d.useFlag("user_feedback_loop");
  const privacy = d.useAssistantPrivacyQuery({ enabled: hasSidekick && !!user?.userId });
  const accountCreatedAt = user?.createdAt;
  const isSidekickNews = isSidekickNewsTo(hasSidekick, privacy);

  return useMemo(() => {
    const available = hasSidekick ? WITH_SIDEKICK : WITHOUT_SIDEKICK;
    if (!accountCreatedAt || isSidekickNews === null) return { available, news: null };
    const isOrganizationsNews = new Date(accountCreatedAt) < ORGANIZATIONS_RELEASED_AT;
    return { available, news: available.filter(id => (id === SIDEKICK_RELEASE_ID ? isSidekickNews : isOrganizationsNews)) };
  }, [hasSidekick, accountCreatedAt, isSidekickNews]);
}

/** Agreeing to any version of the consent means they used Sidekick; a consent that fails to load skips the release instead of holding back the others. */
function isSidekickNewsTo(hasSidekick: boolean, privacy: ReturnType<typeof useAssistantPrivacyQuery>): boolean | null {
  if (!hasSidekick || privacy.isError) return false;
  if (!privacy.data) return null;
  return privacy.data.consent === null;
}
