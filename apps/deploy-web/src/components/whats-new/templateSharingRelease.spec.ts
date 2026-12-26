import { describe, expect, it, vi } from "vitest";

import { TEMPLATE_SHARING_RELEASE_ID, TEMPLATE_SHARING_RELEASED_AT, templateSharingRelease } from "./templateSharingRelease";
import { TOUR_TARGET } from "./tourTargets";

const SOURCES_STEP = {
  id: "template-sources",
  title: "Official and community templates",
  body: "Official templates come from Akash. Community templates are shared by Akash users and aren't reviewed by Akash, so check them before you deploy.",
  hint: "Click Community to see what people shared",
  hintIcon: "click",
  placement: "bottom",
  padding: 4,
  radius: 13,
  onTargetClick: "advance",
  findTarget: expect.any(Function),
  prepare: expect.any(Function)
};

const MY_TEMPLATES_STEP = {
  id: "my-templates",
  title: "Your templates live here",
  body: "Every template you save is listed in My templates. Open one to share it with your organization or make it public.",
  hint: "Click My templates",
  hintIcon: "click",
  placement: "bottom",
  padding: 5,
  radius: 12,
  onTargetClick: "advance",
  findTarget: expect.any(Function),
  prepare: expect.any(Function)
};

describe(templateSharingRelease.name, () => {
  it("dates the release to the day after the flag went on in production", () => {
    expect(TEMPLATE_SHARING_RELEASED_AT.toISOString()).toBe("2026-12-22T00:00:00.000Z");
  });

  it("announces Template Sharing in three slides, without a badge", () => {
    const { release } = setup();

    expect(release).toMatchObject({ id: TEMPLATE_SHARING_RELEASE_ID, name: "Template Sharing" });
    expect(release.badge).toBeUndefined();
    expect(release.slides).toEqual([
      {
        sceneId: "templateGallery",
        title: "Deploy templates shared by the community",
        body: "The Templates gallery now lists templates other Akash users published, next to the official ones. Sort by popular or trending, and see how often deployments stay up."
      },
      {
        sceneId: "templateSave",
        title: "Save any setup as a template",
        body: "Click Save as template on a deployment or while you configure one. Only a title is needed, and it stays private to its project until you share it."
      },
      {
        sceneId: "templateShare",
        title: "Share it with your team, or everyone",
        body: "Click Share on the template page to give your organization access, or make it public. Akash runs publish checks first, then it shows up in the gallery."
      }
    ]);
  });

  it("tours the gallery's source filter, then My templates", () => {
    const { release } = setup();

    expect(release.tour).toEqual([SOURCES_STEP, MY_TEMPLATES_STEP]);
  });

  it.each([0, 1])("brings up the Templates page before step %i points at it", stepIndex => {
    const { release, showTemplates } = setup();

    release.tour[stepIndex].prepare?.();

    expect(showTemplates).toHaveBeenCalledExactlyOnceWith();
  });

  it.each([
    [0, TOUR_TARGET.templateSources],
    [1, TOUR_TARGET.myTemplates]
  ])("points step %i at its control", (stepIndex, targetName) => {
    const { release } = setup();
    const control = document.createElement("div");
    control.dataset.tourTarget = targetName;
    document.body.append(control);

    expect(release.tour[stepIndex].findTarget()).toBe(control);

    control.remove();
  });

  function setup() {
    const showTemplates = vi.fn();
    const release = templateSharingRelease({ showTemplates });
    return { release, showTemplates };
  }
});
