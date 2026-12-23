"use client";
import type { FC, ReactNode } from "react";
import { useMemo } from "react";
import { Badge, Button, Card, CardContent, CustomTooltip, Skeleton } from "@akashnetwork/ui/components";
import { cn } from "@akashnetwork/ui/utils";
import { Info, Pencil } from "lucide-react";

import { AskAssistantButton } from "@src/components/assistant/AskAssistantButton/AskAssistantButton";
import { useLocalNotes } from "@src/components/LocalNoteManager";
import { DeploymentProjectBreadcrumb } from "@src/components/projects/DeploymentProjectBreadcrumb/DeploymentProjectBreadcrumb";
import { describeHardware } from "@src/components/reservations/reservationFormat";
import { useDeploymentReservation } from "@src/components/reservations/useReservedDeployments";
import { ConfidentialComputeBadge } from "@src/components/shared/ConfidentialComputeBadge";
import { CostBreakdownTooltip } from "@src/components/shared/CostBreakdownTooltip";
import { CostRate } from "@src/components/shared/CostRate";
import { GpuInterconnectBadge } from "@src/components/shared/GpuInterconnectBadge";
import { TrialDeploymentBadge } from "@src/components/shared/TrialDeploymentBadge";
import { useWallet } from "@src/context/WalletProvider";
import { useCanManageDeployment } from "@src/hooks/useCanManageDeployment/useCanManageDeployment";
import { useDeclaredGpuInterconnect } from "@src/hooks/useDeclaredGpuInterconnect";
import { useDeclaredTeeTypes } from "@src/hooks/useDeclaredTeeTypes";
import { useDeploymentDefinition } from "@src/hooks/useDeploymentDefinition/useDeploymentDefinition";
import { useDeploymentEscrowBalance } from "@src/hooks/useDeploymentEscrowBalance/useDeploymentEscrowBalance";
import { type ResolvedDeploymentStatus, useDeploymentStatus } from "@src/hooks/useDeploymentStatus/useDeploymentStatus";
import { useHasDeploymentStopped } from "@src/hooks/useHasDeploymentStopped";
import { isLeaseStatusWithheld, useProviderCredentials } from "@src/hooks/useProviderCredentials/useProviderCredentials";
import { useTickingNow } from "@src/hooks/useTickingNow";
import { useDeploymentSettingQuery } from "@src/queries/deploymentSettingsQuery";
import { useLeaseStatuses } from "@src/queries/useLeaseQuery";
import type { DeploymentDto, LeaseDto } from "@src/types/deployment";
import type { ApiProviderList } from "@src/types/provider";
import { isLeaseLive } from "@src/utils/leaseUtils";
import { roundDecimal } from "@src/utils/mathHelpers";
import { getRuntimeLimitCountdown } from "@src/utils/runtimeLimitUtils";
import { formatByteSize } from "@src/utils/unitUtils";
import { DeploymentCreatedBy } from "./DeploymentCreatedBy/DeploymentCreatedBy";
import { GpuLabel } from "./DeploymentPlacements/GpuLabel";
import {
  countPlacementServices,
  getDeploymentGpuModels,
  parseManifestServices,
  parseServicesByPlacement,
  resolveDeploymentGpus,
  summarizeWorkloadStatusUnlessWithheld
} from "./DeploymentPlacements/placementModel";
import { DeploymentTemplateSource } from "./DeploymentTemplateSource/DeploymentTemplateSource";
import { DeploymentVisitControl } from "./DeploymentVisitControl/DeploymentVisitControl";
import { DeploymentStatusBadge } from "./DeploymentStatusBadge";
import { RuntimeLimitMeter } from "./RuntimeLimitMeter";

export const DEPENDENCIES = {
  useLocalNotes,
  useDeploymentStatus,
  useDeploymentDefinition,
  useWallet,
  useDeploymentEscrowBalance,
  useDeploymentSettingQuery,
  useDeclaredTeeTypes,
  useDeclaredGpuInterconnect,
  useLeaseStatuses,
  useCanManageDeployment,
  useProviderCredentials,
  useDeploymentReservation,
  CostRate,
  CostBreakdownTooltip,
  DeploymentVisitControl,
  CustomTooltip,
  ConfidentialComputeBadge,
  GpuInterconnectBadge,
  TrialDeploymentBadge,
  DeploymentProjectBreadcrumb,
  DeploymentCreatedBy,
  DeploymentTemplateSource,
  AskAssistantButton
};

/**
 * Renaming is a secondary affordance, so the pencil stays out of the way until the title row is hovered. Where hover
 * does not exist (touch) it stays visible, and keyboard focus reveals it everywhere. `opacity` rather than
 * `visibility`, which would drop the button out of the tab order and make the focus rule unreachable.
 */
const HOVER_REVEALED = "transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100";

export const ASK_ABOUT_DEPLOYMENT_QUESTION = "Is anything wrong with this deployment?";

export function diagnoseQuestionOf({ label, reason, launch }: Pick<ResolvedDeploymentStatus, "label" | "reason" | "launch">): string {
  const detail = reason ?? (launch?.phase === "failed" ? launch.reason : undefined);
  return `This deployment shows "${label}"${detail ? ` (${detail})` : ""}. What went wrong, and how do I fix it?`;
}

export interface DeploymentDetailHeaderProps {
  deployment: DeploymentDto;
  leases: LeaseDto[] | null | undefined;
  providers: ApiProviderList[];
  isLoadingLeaseGpus?: boolean;
  dependencies?: typeof DEPENDENCIES;
}

export const DeploymentDetailHeader: FC<DeploymentDetailHeaderProps> = ({
  deployment,
  leases,
  providers,
  isLoadingLeaseGpus = false,
  dependencies: d = DEPENDENCIES
}) => {
  const { changeDeploymentName } = d.useLocalNotes();
  const { isTrialing } = d.useWallet();
  const { denom } = d.useDeploymentEscrowBalance({ deployment, leases });
  const { data: settings } = d.useDeploymentSettingQuery({ dseq: deployment.dseq, pollUntilRuntimeAnchored: true });
  const teeTypes = d.useDeclaredTeeTypes(deployment);
  const interconnect = d.useDeclaredGpuInterconnect(deployment);
  const { canManage } = d.useCanManageDeployment(deployment.dseq);
  const reservation = d.useDeploymentReservation(deployment.dseq, leases)?.reservation;

  const liveLeases = useMemo(() => leases?.filter(isLeaseLive) ?? [], [leases]);
  const liveLeaseItems = useMemo(
    () => liveLeases.map(lease => ({ lease, provider: providers.find(provider => provider.owner === lease.provider) })),
    [liveLeases, providers]
  );
  const statuses = d.useLeaseStatuses(liveLeaseItems, { refetchInterval: 30_000 });
  const { tokenMode } = d.useProviderCredentials();
  const workload = summarizeWorkloadStatusUnlessWithheld(statuses, isLeaseStatusWithheld(tokenMode, statuses));
  const status = d.useDeploymentStatus({ dseq: deployment.dseq, state: deployment.state, leases, workload, consoleCloseReason: settings?.consoleCloseReason });
  const costPerBlockUDenom = liveLeases.reduce((sum, lease) => sum + parseFloat(lease.price.amount), 0);
  const liveGpuCount = liveLeases.reduce((sum, lease) => sum + (lease.gpuAmount ?? 0), 0);

  const hasStopped = useHasDeploymentStopped({ deployment, leases });
  const runtimeEndsAt = settings?.runtimeEndsAt ?? null;
  const now = useTickingNow(!!runtimeEndsAt && !hasStopped);
  const runtimeLimitCountdown = settings?.runtimeLimitHours
    ? getRuntimeLimitCountdown({ runtimeLimitHours: settings.runtimeLimitHours, runtimeEndsAt, hasStopped, now })
    : null;

  const definition = d.useDeploymentDefinition(deployment.dseq);
  const definitionSdl = definition.sdl;
  const servicesCount = useMemo(
    () => countPlacementServices(leases ?? [], parseServicesByPlacement(definitionSdl), parseManifestServices(definitionSdl)),
    [leases, definitionSdl]
  );

  const name = definition.name || `Deployment #${deployment.dseq}`;

  return (
    <div className="flex flex-col gap-6 py-6 lg:flex-row lg:items-start lg:justify-between">
      <div className="space-y-3">
        <d.DeploymentProjectBreadcrumb dseq={deployment.dseq} />
        <div className="flex flex-wrap items-center gap-2">
          <DeploymentStatusBadge status={status} leases={leases} />
          {status.reason && <span className="text-sm text-muted-foreground">{status.reason}</span>}
          <d.ConfidentialComputeBadge teeTypes={teeTypes} />
          <d.GpuInterconnectBadge interconnect={interconnect} />
        </div>
        <div className="group flex items-center gap-2">
          <h1 className="text-3xl font-bold tracking-tight">{name}</h1>
          {canManage && (
            <Button
              aria-label="Edit deployment name"
              variant="ghost"
              size="icon"
              className={cn("h-8 w-8", HOVER_REVEALED)}
              onClick={() => changeDeploymentName(deployment.dseq)}
            >
              <Pencil className="h-4 w-4" />
            </Button>
          )}
        </div>
        <d.DeploymentCreatedBy dseq={deployment.dseq} />
        <d.DeploymentTemplateSource dseq={deployment.dseq} />
        <div className="flex flex-wrap items-center gap-2">
          <d.DeploymentVisitControl leases={leases ?? []} providers={providers} />
          {status.tone === "warning" ? (
            <d.AskAssistantButton
              dseq={deployment.dseq}
              question={diagnoseQuestionOf(status)}
              label="Diagnose with Sidekick"
              variant="default"
              size="md"
              sendsQuestion
            />
          ) : (
            <d.AskAssistantButton dseq={deployment.dseq} question={ASK_ABOUT_DEPLOYMENT_QUESTION} label="Ask Sidekick" variant="outline" size="md" />
          )}
        </div>
      </div>

      <Card className="w-full shrink-0 lg:w-auto">
        <CardContent className="flex flex-col gap-5 p-6">
          <div className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4 sm:gap-x-10">
            <SummaryItem label="TOTAL SERVICES">
              {definition.source === "resolving" ? <Skeleton className="h-5 w-6" data-testid="services-count-skeleton" /> : servicesCount}
            </SummaryItem>
            <SummaryItem
              label={
                <span className="inline-flex items-center gap-1">
                  COST
                  {!!costPerBlockUDenom && !reservation && (
                    <d.CostBreakdownTooltip perBlockUDenom={costPerBlockUDenom} denom={denom} gpuCount={liveGpuCount}>
                      <Info width={12} height={12} className="text-muted-foreground" />
                    </d.CostBreakdownTooltip>
                  )}
                </span>
              }
            >
              {reservation ? (
                <span className="inline-flex items-center gap-2">
                  Included in the reservation
                  <Badge variant="outline">Preview data</Badge>
                </span>
              ) : costPerBlockUDenom ? (
                <d.CostRate perBlockUDenom={costPerBlockUDenom} denom={denom} gpuCount={liveGpuCount} hideBreakdownTooltip />
              ) : (
                "—"
              )}
            </SummaryItem>
            {runtimeLimitCountdown && (
              <SummaryItem
                label={
                  <span className="inline-flex items-center gap-1">
                    RUNTIME LIMIT
                    <d.CustomTooltip title="This deployment closes automatically once its runtime limit is reached. Unused funds are returned to your balance.">
                      <Info width={12} height={12} className="text-muted-foreground" />
                    </d.CustomTooltip>
                  </span>
                }
              >
                <div className="min-w-24 space-y-1.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <span>{runtimeLimitCountdown.remainingLabel}</span>
                    {runtimeLimitCountdown.status !== "unanchored" && (
                      <span className="text-xs font-normal text-muted-foreground">{runtimeLimitCountdown.limitLabel}</span>
                    )}
                  </div>
                  <RuntimeLimitMeter countdown={runtimeLimitCountdown} />
                </div>
              </SummaryItem>
            )}
            {isTrialing && (
              <div>
                <d.TrialDeploymentBadge createdHeight={deployment.createdAt} />
              </div>
            )}
          </div>
          {reservation && <div className="-mb-2 text-xs font-medium text-muted-foreground">HARDWARE · ON {describeHardware(reservation)}</div>}
          <div className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4 sm:gap-x-10">
            <SummaryItem label="GPU">
              <GpuLabel
                gpuAmount={deployment.gpuAmount ?? 0}
                models={getDeploymentGpuModels(deployment.groups)}
                resolved={resolveDeploymentGpus(leases)}
                isLoading={isLoadingLeaseGpus}
              />
            </SummaryItem>
            <SummaryItem label="vCPU">{roundDecimal(deployment.cpuAmount, 2)}</SummaryItem>
            <SummaryItem label="MEMORY">{formatByteSize(deployment.memoryAmount)}</SummaryItem>
            <SummaryItem label="STORAGE">{formatByteSize(deployment.storageAmount)}</SummaryItem>
          </div>
        </CardContent>
      </Card>
    </div>
  );
};

const SummaryItem: FC<{ label: ReactNode; children: ReactNode }> = ({ label, children }) => (
  <div className="space-y-1.5">
    <div className="whitespace-nowrap text-xs font-medium text-muted-foreground">{label}</div>
    <div className="whitespace-nowrap text-sm font-medium">{children}</div>
  </div>
);
