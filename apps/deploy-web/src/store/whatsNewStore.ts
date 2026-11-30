import { atom } from "jotai";
import { atomWithStorage } from "jotai/utils";

import type { WhatsNewReleaseId } from "@src/components/whats-new/releases";

export type WhatsNewView = "announcement" | "tour";

/** The instant per-browser copy of what the account has seen, so retiring a release never waits on the API. */
export const seenWhatsNewReleasesAtom = atomWithStorage<string[]>("console.whatsNew.seen", [], undefined, { getOnInit: true });

export const whatsNewViewAtom = atom<WhatsNewView | null>(null);

/** Outlives the view, so the announcement keeps its copy while it fades out. */
export const shownWhatsNewReleaseAtom = atom<WhatsNewReleaseId | null>(null);
