import { useSetAtom } from "jotai";
import { useRouter } from "next/navigation";

import { createConfigureDraft } from "@src/components/deployments/ConfigureDeployment/useConfigureDraft/useConfigureDraft";
import { useTabReservationId } from "@src/components/reservations/useTabReservationId";
import { deployTargetProjectIdAtom } from "@src/store/deployTargetStore";
import { secretReferenceNamesIn } from "@src/utils/sdl/sdlSecrets";
import { UrlService } from "@src/utils/urlUtils";

// eslint-disable-next-line akash/dependencies-component-or-hook
export const DEPENDENCIES = { useRouter, UrlService, createConfigureDraft, useTabReservationId };

export interface RedeployInput {
  /** The previous deployment's resolved SDL, which seeds the editor when present. */
  sdl?: string;
  /** The previous deployment's name, carried through so it prefills on the new flow. */
  name?: string;
  /** The deployment being redeployed; named on the draft when its SDL references secrets, so the new deployment can inherit their stored values. */
  sourceDseq?: string;
  /** The project the previous deployment is filed in, which the new one goes to; without one the project picker asks. */
  projectId?: string | null;
  /** The gallery template the previous deployment was created from, which the new one is recorded as created from too. */
  templateId?: string;
  /** The reservation the page deploys on; without it the redeploy stays on the reservation the tab deploys on, or goes to the open market. */
  reservationId?: string;
}

/** Opens the configure flow on a draft minted from the previous SDL, or blank without one; redeploy always starts a fresh deployment, so the original dseq is dropped. */
export function useRedeploy(dependencies = DEPENDENCIES) {
  const d = dependencies;
  const router = d.useRouter();
  const handOverProject = useSetAtom(deployTargetProjectIdAtom);
  const tabReservationId = d.useTabReservationId();

  return function redeploy({ sdl, name, sourceDseq, projectId, templateId, reservationId: pageReservationId }: RedeployInput) {
    const reservationId = pageReservationId ?? tabReservationId;
    handOverProject(projectId ?? null);
    if (sdl) {
      const inheritsSecrets = !!sourceDseq && secretReferenceNamesIn(sdl).size > 0;
      const draftId = d.createConfigureDraft(sdl, { name, ...(inheritsSecrets ? { inheritSecretsFrom: sourceDseq } : {}) });
      router.push(d.UrlService.configureDeployment({ draftId, templateId, reservation: reservationId }));
      return;
    }
    router.push(d.UrlService.configureDeployment({ reservation: reservationId }));
  };
}
