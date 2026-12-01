import { atom } from "jotai";
import { atomWithStorage } from "jotai/utils";

import type { WhatsNewReleaseId } from "@src/components/whats-new/releases";

export type WhatsNewView = "announcement" | "tour";

/** Kept per browser, so retiring a release is instant and never waits on the API; the account copy in `user.whatsNewSeenReleaseIds` syncs it across browsers. */
export const seenWhatsNewReleasesAtom = atomWithStorage<string[]>("console.whatsNew.seen", [], undefined, { getOnInit: true });

export const whatsNewViewAtom = atom<WhatsNewView | null>(null);

/** Outlives the view, so the announcement keeps its copy while it fades out. */
export const shownWhatsNewReleaseAtom = atom<WhatsNewReleaseId | null>(null);
