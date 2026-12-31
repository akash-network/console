"use client";
import type { FC } from "react";
import { useState } from "react";
import { Card, Checkbox } from "@akashnetwork/ui/components";
import { Server } from "lucide-react";
import Link from "next/link";

import { DeploymentGitSource } from "@src/components/apps/DeploymentGitSource/DeploymentGitSource";
import { DeploymentProjectChip } from "@src/components/projects/DeploymentProjectChip/DeploymentProjectChip";
import { reservationProviderName } from "@src/components/reservations/reservedDeployments";
import { useDeploymentReservation } from "@src/components/reservations/useReservedDeployments";
import { useDeploymentStatus } from "@src/hooks/useDeploymentStatus/useDeploymentStatus";
import type { ListedDeploymentDto } from "@src/types/deployment";
import type { ApiProviderList } from "@src/types/provider";
import { UrlService } from "@src/utils/urlUtils";
import { resolveDeploymentGpus } from "../DeploymentDetail/DeploymentPlacements/placementModel";
import { DeploymentStatusBadge } from "../DeploymentDetail/DeploymentStatusBadge";
import { DeploymentRecoveryAction } from "../DeploymentRecoveryAction/DeploymentRecoveryAction";
import { DeploymentActionsMenu } from "./DeploymentActionsMenu";
import { DeploymentBadges } from "./DeploymentBadges";
import { DeploymentEndpoints, DeploymentEndpointsPanel } from "./DeploymentEndpoints";
import { DeploymentSpecSummary } from "./DeploymentSpecSummary";
import { useDeploymentReachability } from "./useDeploymentReachability";

export const DEPENDENCIES = {
  useDeploymentReachability,
  useDeploymentStatus,
  useDeploymentReservation,
  DeploymentStatusBadge,
  DeploymentRecoveryAction,
  DeploymentBadges,
  DeploymentEndpoints,
  DeploymentEndpointsPanel,
  DeploymentSpecSummary,
  DeploymentActionsMenu,
  DeploymentProjectChip,
  DeploymentGitSource
};

export interface DeploymentCardProps {
  deployment: ListedDeploymentDto;
  providers: ApiProviderList[] | undefined;
  isSelectable?: boolean;
  isSelected?: boolean;
  isClosing?: boolean;
  canManage?: boolean;
  onSelect?: (input: { id: string; isShiftPressed: boolean }) => void;
  onDeploymentClosed?: () => void;
  dependencies?: typeof DEPENDENCIES;
}

export const DeploymentCard: FC<DeploymentCardProps> = ({
  deployment,
  providers,
  isSelectable,
  isSelected,
  isClosing = false,
  canManage = true,
  onSelect,
  onDeploymentClosed,
  dependencies: d = DEPENDENCIES
}) => {
  const { leases, workload, endpoints, isLoadingEndpoints, unreachableReason } = d.useDeploymentReachability({ deployment, providers });
  const status = d.useDeploymentStatus({ dseq: deployment.dseq, state: deployment.state, leases, workload });
  const reservation = d.useDeploymentReservation(deployment.dseq, leases)?.reservation;
  const [isShowingEndpoints, setIsShowingEndpoints] = useState(false);
  const toggleEndpoints = () => setIsShowingEndpoints(current => !current);
  /** Endpoints can drop below the count that draws the toggle while the panel is open, which would strand it with nothing left to close it. */
  const isShowingEndpointPanel = isShowingEndpoints && endpoints.length > 1;

  return (
    <Card className="flex flex-col overflow-hidden transition-[box-shadow,border-color] duration-200 hover:border-zinc-400 hover:shadow-md dark:hover:border-zinc-600">
      <div className="flex flex-1 flex-col gap-3 p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col">
            <Link href={UrlService.deploymentDetails(deployment.dseq)} className="min-w-0 truncate font-semibold hover:underline">
              {deployment.name || `Deployment #${deployment.dseq}`}
            </Link>
            <d.DeploymentProjectChip projectId={deployment.projectId} />
            <d.DeploymentGitSource dseq={deployment.dseq} />
            {reservation && (
              <span className="mt-1 inline-flex min-w-0 items-center gap-1.5 self-start text-xs text-muted-foreground">
                <Server className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span className="truncate">{reservationProviderName(providers, reservation.providerAddress)}</span>
              </span>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
            <d.DeploymentStatusBadge status={status} leases={leases} isSummarized />
            <d.DeploymentBadges deployment={deployment} />
          </div>
        </div>

        {status.launch?.phase === "failed" && canManage ? (
          <d.DeploymentRecoveryAction dseq={deployment.dseq} recovery={status.launch.recovery} leases={leases ?? []} isCompact />
        ) : (
          <d.DeploymentEndpoints
            endpoints={endpoints}
            isLoading={isLoadingEndpoints}
            unreachableReason={unreachableReason}
            isSpinningUp={status.isSpinningUp}
            isExpanded={isShowingEndpointPanel}
            onToggleExpanded={toggleEndpoints}
          />
        )}

        {isShowingEndpointPanel && <d.DeploymentEndpointsPanel endpoints={endpoints} />}
      </div>

      <div className="flex items-center justify-between gap-3 border-t px-5 py-2">
        <d.DeploymentSpecSummary deployment={deployment} resolvedGpus={resolveDeploymentGpus(deployment.leases)} className="min-w-0 flex-1" />

        <div className="flex shrink-0 items-center gap-1">
          {isSelectable && !isClosing && (
            <Checkbox
              aria-label={`Select deployment ${deployment.name || deployment.dseq}`}
              checked={isSelected}
              expandedTouchTarget
              className="shrink-0"
              onClick={event => onSelect?.({ id: deployment.dseq, isShiftPressed: event.shiftKey })}
            />
          )}
          <d.DeploymentActionsMenu deployment={deployment} onDeploymentClosed={onDeploymentClosed} isClosing={isClosing} canManage={canManage} />
        </div>
      </div>
    </Card>
  );
};
