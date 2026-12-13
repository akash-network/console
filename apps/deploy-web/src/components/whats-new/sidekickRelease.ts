import type { TourStep } from "./SpotlightTour/SpotlightTour";
import type { WhatsNewRelease } from "./releases";
import { findTourTarget, TOUR_TARGET } from "./tourTargets";

export const SIDEKICK_RELEASE_ID = "sidekick-2026-12";

export const SIDEKICK_RELEASED_AT = new Date("2026-12-01T00:00:00Z");

type Audience = {
  /** Below 640px the panel opens full screen, so a coach card beside it would cover it. */
  isPanelBesidePage: boolean;
  openPanel: () => void;
};

export function sidekickRelease({ isPanelBesidePage, openPanel }: Audience): WhatsNewRelease {
  return {
    id: SIDEKICK_RELEASE_ID,
    name: "Sidekick",
    badge: "Beta",
    slides: [
      {
        sceneId: "sidekickAsk",
        title: "Meet Sidekick, your Console assistant",
        body: "Click the sparkle in the header and ask in plain words: deploy something, check a cost, read your logs. Sidekick answers beside the page."
      },
      {
        sceneId: "sidekickDiagnose",
        title: "Find out why a deployment is failing",
        body: "When a deployment needs attention, click Diagnose with Sidekick. It reads the logs and events and tells you what went wrong."
      },
      {
        sceneId: "sidekickConfirm",
        title: "Let it make the fix, with your OK",
        body: "Sidekick can update a deployment, add a secret or fill in the configure form for you. Nothing changes until you confirm."
      }
    ],
    tour: [launcherStep(), ...(isPanelBesidePage ? [panelStep(openPanel)] : [])]
  };
}

function launcherStep(): TourStep {
  return {
    id: "sidekick-launcher",
    title: "Open Sidekick from the header",
    body: "It's on every page, and it stays open while you move around. You can also press Shift+A.",
    hint: "Click to open Sidekick",
    hintIcon: "click",
    placement: "bottom",
    padding: 5,
    radius: 14,
    onTargetClick: "advance",
    findTarget: () => findTourTarget([TOUR_TARGET.assistantLauncher])
  };
}

function panelStep(openPanel: () => void): TourStep {
  return {
    id: "sidekick-panel",
    title: "Ask your first question",
    body: "Pick an example or type your own. The first time, Sidekick asks for your OK before it reads your account.",
    hint: "Click an example, or Agree and start",
    hintIcon: "click",
    placement: "left",
    padding: 0,
    radius: 0,
    onTargetClick: "advance",
    findTarget: () => findTourTarget([TOUR_TARGET.assistantPanel]),
    prepare: openPanel
  };
}
