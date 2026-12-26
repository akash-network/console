import type { TourStep } from "./SpotlightTour/SpotlightTour";
import type { SceneId } from "./WhatsNewScenes/scenes";
import { ORGANIZATIONS_RELEASE_ID, ORGANIZATIONS_RELEASED_AT } from "./organizationsRelease";
import { SIDEKICK_RELEASE_ID, SIDEKICK_RELEASED_AT } from "./sidekickRelease";
import { TEMPLATE_SHARING_RELEASE_ID, TEMPLATE_SHARING_RELEASED_AT } from "./templateSharingRelease";

/** Newest first: seeing a release retires it and every release listed after it. */
export const WHATS_NEW_RELEASE_IDS = [TEMPLATE_SHARING_RELEASE_ID, SIDEKICK_RELEASE_ID, ORGANIZATIONS_RELEASE_ID] as const;

export type WhatsNewReleaseId = (typeof WHATS_NEW_RELEASE_IDS)[number];

/** Every release needs the moment it shipped: an account created from then on never knew Console without it, so it is never announced to that account. */
export const WHATS_NEW_RELEASED_AT: Record<WhatsNewReleaseId, Date> = {
  [TEMPLATE_SHARING_RELEASE_ID]: TEMPLATE_SHARING_RELEASED_AT,
  [SIDEKICK_RELEASE_ID]: SIDEKICK_RELEASED_AT,
  [ORGANIZATIONS_RELEASE_ID]: ORGANIZATIONS_RELEASED_AT
};

export type WhatsNewSlide = { sceneId: SceneId; title: string; body: string };

export type WhatsNewRelease = { id: WhatsNewReleaseId; name: string; badge?: string; slides: WhatsNewSlide[]; tour: TourStep[] };

export type WhatsNewAudience = {
  /** Releases this account can replay from the account menu. */
  available: readonly WhatsNewReleaseId[];
  /** Releases worth announcing to this account, or null until every rule can be decided. */
  news: readonly WhatsNewReleaseId[] | null;
};

export function newestReleaseOf<Id extends string>(candidates: readonly Id[], newestFirst: readonly string[] = WHATS_NEW_RELEASE_IDS): Id | null {
  return newestFirst.find((id): id is Id => candidates.some(candidate => candidate === id)) ?? null;
}

export function nextReleaseToAnnounce<Id extends string>(
  news: readonly Id[],
  seenReleaseIds: readonly string[],
  newestFirst: readonly string[] = WHATS_NEW_RELEASE_IDS
): Id | null {
  return newestReleaseOf(
    news.filter(id => !seenReleaseIds.includes(id)),
    newestFirst
  );
}

export function releasesNewlySeenThrough(
  releaseId: string,
  seenReleaseIds: readonly string[],
  newestFirst: readonly string[] = WHATS_NEW_RELEASE_IDS
): string[] {
  const retired = newestFirst.slice(newestFirst.indexOf(releaseId));
  return retired.filter(id => !seenReleaseIds.includes(id));
}

export function markSeenThrough(releaseId: string, seenReleaseIds: string[], newestFirst: readonly string[] = WHATS_NEW_RELEASE_IDS): string[] {
  const newlySeen = releasesNewlySeenThrough(releaseId, seenReleaseIds, newestFirst);
  return newlySeen.length > 0 ? [...seenReleaseIds, ...newlySeen] : seenReleaseIds;
}
