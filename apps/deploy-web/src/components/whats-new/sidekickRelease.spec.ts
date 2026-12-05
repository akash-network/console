import { describe, expect, it, vi } from "bun:test";

import { SIDEKICK_RELEASE_ID, sidekickRelease } from "./sidekickRelease";
import { TOUR_TARGET } from "./tourTargets";

const LAUNCHER_STEP = {
  id: "sidekick-launcher",
  title: "Open Sidekick from the header",
  body: "It's on every page, and it stays open while you move around. You can also press Shift+A.",
  hint: "Click to open Sidekick",
  hintIcon: "click",
  placement: "bottom",
  padding: 5,
  radius: 14,
  onTargetClick: "advance",
  findTarget: expect.any(Function)
};

const PANEL_STEP = {
  id: "sidekick-panel",
  title: "Ask your first question",
  body: "Pick an example or type your own. The first time, Sidekick asks for your OK before it reads your account.",
  hint: "Click an example, or Agree and start",
  hintIcon: "click",
  placement: "left",
  padding: 0,
  radius: 0,
  onTargetClick: "advance",
  findTarget: expect.any(Function),
  prepare: expect.any(Function)
};

describe(sidekickRelease.name, () => {
  it("announces Sidekick as a beta in three slides", () => {
    const { release } = setup();

    expect(release).toMatchObject({ id: SIDEKICK_RELEASE_ID, name: "Sidekick", badge: "Beta" });
    expect(release.slides).toEqual([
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
    ]);
  });

  it("tours the launcher, then the panel beside the page", () => {
    const { release } = setup();

    expect(release.tour).toEqual([LAUNCHER_STEP, PANEL_STEP]);
  });

  it("stops after the launcher when the panel would cover the page", () => {
    const { release } = setup({ isPanelBesidePage: false });

    expect(release.tour).toEqual([LAUNCHER_STEP]);
  });

  it("leaves out the shortcut where it is not bound", () => {
    const { release } = setup({ hasShortcut: false });

    expect(release.tour[0].body).toBe("It's on every page, and it stays open while you move around.");
  });

  it("opens the panel before pointing at it", () => {
    const { release, openPanel } = setup();

    release.tour[1].prepare?.();

    expect(openPanel).toHaveBeenCalledOnce();
  });

  it.each([
    [0, TOUR_TARGET.assistantLauncher],
    [1, TOUR_TARGET.assistantPanel]
  ])("points step %i at its control", (stepIndex, targetName) => {
    const { release } = setup();
    const control = document.createElement("div");
    control.dataset.tourTarget = targetName;
    document.body.append(control);

    expect(release.tour[stepIndex].findTarget()).toBe(control);

    control.remove();
  });

  function setup(input: { hasShortcut?: boolean; isPanelBesidePage?: boolean } = {}) {
    const openPanel = vi.fn();
    const release = sidekickRelease({ hasShortcut: input.hasShortcut ?? true, isPanelBesidePage: input.isPanelBesidePage ?? true, openPanel });
    return { release, openPanel };
  }
});
