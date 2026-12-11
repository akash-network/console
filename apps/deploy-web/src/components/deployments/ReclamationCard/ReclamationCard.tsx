"use client";
import { useState } from "react";
import { Alert, AlertDescription, AlertTitle, Button, buttonVariants, Spinner } from "@akashnetwork/ui/components";
import { cn } from "@akashnetwork/ui/utils";
import { TriangleAlert } from "lucide-react";
import Link from "next/link";

import { useCanManageDeployment } from "@src/hooks/useCanManageDeployment/useCanManageDeployment";
import { useCloseDeployment } from "@src/hooks/useCloseDeployment/useCloseDeployment";
import { useClosingDeployments } from "@src/hooks/useClosingDeployments/useClosingDeployments";
import { isUsableDeploymentDefinition, useDeploymentDefinition } from "@src/hooks/useDeploymentDefinition/useDeploymentDefinition";
import { useManagedDeploymentConfirm } from "@src/hooks/useManagedDeploymentConfirm";
import { useNewDeploymentUrl } from "@src/hooks/useNewDeploymentUrl/useNewDeploymentUrl";
import { useRedeploy } from "@src/hooks/useRedeploy/useRedeploy";
import type { LeaseDto } from "@src/types/deployment";
import { getLeaseCloseReasonLabel } from "@src/utils/reclamationUtils";

export const DEPENDENCIES = {
  useCloseDeployment,
  useClosingDeployments,
  useManagedDeploymentConfirm,
  useDeploymentDefinition,
  useNewDeploymentUrl,
  useRedeploy,
  useCanManageDeployment
};

/** Why the lease needs recovering: its provider closed it, or its provider stopped answering while the lease is still live. */
export type LeaseRecoveryCause = "reclaimed" | "unreachable";

type Props = {
  lease: LeaseDto;
  dseq: string;
  cause?: LeaseRecoveryCause;
  onClosed?: () => void;
  dependencies?: typeof DEPENDENCIES;
};

const UNREACHABLE_TITLE = "Provider not responding";

const EXPLANATIONS: Record<LeaseRecoveryCause, { situation: string; nextStep: string }> = {
  reclaimed: {
    situation: "This deployment was stopped by the provider, so it's no longer running.",
    nextStep: "Redeploy to get back online, or close it to recover any unused funds."
  },
  unreachable: {
    situation: "Console can't reach this provider, so it can't show the status, logs or URLs of these services, and they may be down.",
    nextStep: "Short outages often clear on their own. If it lasts, close this deployment to get the remaining funds back and redeploy it on another provider."
  }
};

/**
 * Per-lease card for a lease the owner has to recover from by hand, with Close (recover the escrow still locked in the
 * deployment) + Redeploy, since there is no restart. The live, still-running reclamation case is handled by ReclamationBanner.
 */
export const ReclamationCard: React.FunctionComponent<Props> = ({ lease, dseq, cause = "reclaimed", onClosed, dependencies = DEPENDENCIES }) => {
  const {
    useCloseDeployment,
    useClosingDeployments,
    useManagedDeploymentConfirm,
    useDeploymentDefinition,
    useNewDeploymentUrl,
    useRedeploy,
    useCanManageDeployment
  } = dependencies;
  const closeDeployment = useCloseDeployment();
  const isClosingInBackground = useClosingDeployments().has(dseq);
  const { closeDeploymentConfirm } = useManagedDeploymentConfirm();
  const newDeploymentUrl = useNewDeploymentUrl();
  const redeploy = useRedeploy();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const { canManage, isLoading: isLoadingManagement } = useCanManageDeployment(dseq);
  const isReadOnly = !canManage && !isLoadingManagement;

  const title = cause === "unreachable" ? UNREACHABLE_TITLE : getLeaseCloseReasonLabel(lease.reclamation?.reason ?? lease.reason);
  const explanation = EXPLANATIONS[cause];
  const definition = useDeploymentDefinition(dseq, { acceptReferences: true });
  const canRedeploy = definition.source === "resolving" || isUsableDeploymentDefinition(definition);

  const confirmAndClose = async () => {
    const isConfirmed = await closeDeploymentConfirm([dseq]);
    if (!isConfirmed) return;

    setIsSubmitting(true);
    try {
      if ((await closeDeployment(dseq)) === "closed") onClosed?.();
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Alert variant="warning" className="p-4">
      <TriangleAlert className="h-4 w-4" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>
          {explanation.situation} {isReadOnly ? "Ask someone who can deploy into this project to redeploy or close it." : explanation.nextStep}
        </p>
        {canManage && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button variant="default" size="sm" onClick={confirmAndClose} disabled={isSubmitting || isClosingInBackground}>
              {isSubmitting ? <Spinner size="small" /> : isClosingInBackground ? "Closing…" : "Close & refund"}
            </Button>
            {canRedeploy ? (
              <Button
                variant="outline"
                size="sm"
                className="text-foreground"
                disabled={definition.source === "resolving"}
                onClick={() => redeploy({ sdl: definition.sdl, name: definition.name, sourceDseq: dseq })}
              >
                Redeploy
              </Button>
            ) : (
              <Link href={newDeploymentUrl()} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "text-foreground")}>
                Start a new deployment
              </Link>
            )}
          </div>
        )}
      </AlertDescription>
    </Alert>
  );
};
