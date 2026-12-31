import type { TourStep } from "./SpotlightTour/SpotlightTour";
import type { WhatsNewRelease } from "./releases";
import { findTourTarget, TOUR_TARGET } from "./tourTargets";

export const TEMPLATE_SHARING_RELEASE_ID = "template-sharing-2026-12";

/** The day after the template_marketplace flag went on in production. */
export const TEMPLATE_SHARING_RELEASED_AT = new Date("2026-12-22T00:00:00Z");

type Audience = { showTemplates: () => void };

export function templateSharingRelease({ showTemplates }: Audience): WhatsNewRelease {
  return {
    id: TEMPLATE_SHARING_RELEASE_ID,
    name: "Template Sharing",
    slides: [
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
    ],
    tour: [sourcesStep(showTemplates), myTemplatesStep(showTemplates)]
  };
}

function sourcesStep(showTemplates: () => void): TourStep {
  return {
    id: "template-sources",
    title: "Official and community templates",
    body: "Official templates come from Akash. Community templates are shared by Akash users and aren't reviewed by Akash, so check them before you deploy.",
    hint: "Click Community to see what people shared",
    hintIcon: "click",
    placement: "bottom",
    padding: 4,
    radius: 13,
    onTargetClick: "advance",
    findTarget: () => findTourTarget([TOUR_TARGET.templateSources]),
    prepare: showTemplates
  };
}

function myTemplatesStep(showTemplates: () => void): TourStep {
  return {
    id: "my-templates",
    title: "Your templates live here",
    body: "Every template you save is listed in My templates. Open one to share it with your organization or make it public.",
    hint: "Click My templates",
    hintIcon: "click",
    placement: "bottom",
    padding: 5,
    radius: 12,
    onTargetClick: "advance",
    findTarget: () => findTourTarget([TOUR_TARGET.myTemplates]),
    prepare: showTemplates
  };
}
