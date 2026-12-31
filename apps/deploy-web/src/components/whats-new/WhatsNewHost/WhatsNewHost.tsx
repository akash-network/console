"use client";
import { useCallback, useMemo, useState } from "react";
import { useMediaQuery } from "@akashnetwork/ui/hooks";
import { useAtom, useAtomValue } from "jotai";
import { usePathname, useRouter } from "next/navigation";

import { useAssistantPanel } from "@src/components/assistant/useAssistantPanel/useAssistantPanel";
import { canManageProjects } from "@src/components/organizations/organizationAccess";
import { useActiveOrganization } from "@src/context/OrganizationProvider/OrganizationProvider";
import { useServices } from "@src/context/ServicesProvider";
import { shownWhatsNewReleaseAtom, whatsNewViewAtom } from "@src/store/whatsNewStore";
import { UrlService } from "@src/utils/urlUtils";
import { ORGANIZATIONS_RELEASE_ID, organizationsRelease } from "../organizationsRelease";
import type { WhatsNewRelease, WhatsNewReleaseId } from "../releases";
import { SIDEKICK_RELEASE_ID, sidekickRelease } from "../sidekickRelease";
import type { Box } from "../SpotlightTour/placeCoachCard";
import type { TourOutcome } from "../SpotlightTour/SpotlightTour";
import { SpotlightTour } from "../SpotlightTour/SpotlightTour";
import { TEMPLATE_SHARING_RELEASE_ID, templateSharingRelease } from "../templateSharingRelease";
import { WhatsNewModal } from "../WhatsNewModal/WhatsNewModal";

export const DEPENDENCIES = { useActiveOrganization, useRouter, usePathname, useMediaQuery, useAssistantPanel, WhatsNewModal, SpotlightTour };

type Props = { dependencies?: typeof DEPENDENCIES };

/** Mounted above the pages so the tour survives the navigation its steps trigger. */
export function WhatsNewHost({ dependencies: d = DEPENDENCIES }: Props) {
  const releaseId = useAtomValue(shownWhatsNewReleaseAtom);
  const release = useRelease(releaseId, d);

  return release ? <ShownRelease release={release} dependencies={d} /> : null;
}

function useRelease(releaseId: WhatsNewReleaseId | null, d: typeof DEPENDENCIES): WhatsNewRelease | null {
  const { activeOrganization } = d.useActiveOrganization();
  const router = d.useRouter();
  const pathname = d.usePathname();
  const role = activeOrganization?.role;
  const isPanelBesidePage = d.useMediaQuery("(min-width: 640px)");
  const { open: openPanel } = d.useAssistantPanel();

  return useMemo(() => {
    if (releaseId === TEMPLATE_SHARING_RELEASE_ID) return templateSharingRelease({ showTemplates: () => pushUnlessOn(UrlService.templates()) });
    if (releaseId === SIDEKICK_RELEASE_ID) return sidekickRelease({ isPanelBesidePage, openPanel: () => openPanel() });
    if (releaseId !== ORGANIZATIONS_RELEASE_ID) return null;
    return organizationsRelease({
      canManageProjects: !!role && canManageProjects(role),
      showProjects: () => pushUnlessOn(UrlService.projects())
    });

    function pushUnlessOn(url: string) {
      if (pathname !== url) router.push(url);
    }
  }, [releaseId, role, pathname, router, isPanelBesidePage, openPanel]);
}

function ShownRelease({ release, dependencies: d }: { release: WhatsNewRelease; dependencies: typeof DEPENDENCIES }) {
  const [view, setView] = useAtom(whatsNewViewAtom);
  const [tourOrigin, setTourOrigin] = useState<Box | null>(null);
  const { analyticsService } = useServices();

  const closeAnnouncement = useCallback(() => setView(null), [setView]);

  const startTour = (cardBox: Box | null) => {
    setTourOrigin(cardBox);
    setView("tour");
    release.tour[0].prepare?.();
    analyticsService.track("whats_new_tour_started", { category: "user", release: release.id, steps: release.tour.length });
  };

  const endTour = useCallback(
    ({ stepId, isCompleted }: TourOutcome) => {
      setView(null);
      analyticsService.track("whats_new_tour_ended", { category: "user", release: release.id, step: stepId, completed: isCompleted });
    },
    [setView, analyticsService, release.id]
  );

  return (
    <>
      <d.WhatsNewModal
        release={release}
        isOpen={view === "announcement"}
        isHandingOffToTour={view === "tour"}
        onClose={closeAnnouncement}
        onTryIt={startTour}
      />
      <d.SpotlightTour steps={release.tour} isOpen={view === "tour"} origin={tourOrigin} onEnd={endTour} />
    </>
  );
}
