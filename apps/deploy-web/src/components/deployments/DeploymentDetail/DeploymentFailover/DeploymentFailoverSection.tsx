"use client";
import type { FC } from "react";
import { useEffect, useId, useRef, useState } from "react";
import { extractApiErrorMessage, isApiError } from "@akashnetwork/openapi-sdk";
import { Button, Skeleton, Snackbar, Switch } from "@akashnetwork/ui/components";
import Link from "next/link";
import { useSnackbar } from "notistack";

import { SettingsCard, SettingsRow } from "@src/components/layout/SettingsCard/SettingsCard";
import { SettingsSection } from "@src/components/layout/SettingsSection/SettingsSection";
import { useFlag } from "@src/hooks/useFlag";
import { useDeploymentFailoverMovesQuery, useDeploymentFailoverQuery, useUpdateDeploymentFailoverMutation } from "@src/queries/useDeploymentFailoverQueries";
import type { DeploymentFailover } from "@src/types/deployment-failover";
import { UrlService } from "@src/utils/urlUtils";
import { FailoverDomains } from "./FailoverDomains";
import { FailoverMoveList } from "./FailoverMoveList";
import { MoveWithoutDataDialog } from "./MoveWithoutDataDialog";

export const DEPENDENCIES = {
  useFlag,
  useDeploymentFailoverQuery,
  useDeploymentFailoverMovesQuery,
  useUpdateDeploymentFailoverMutation,
  useSnackbar,
  FailoverDomains,
  FailoverMoveList,
  MoveWithoutDataDialog
};

type Props = {
  dseq: string;
  canManage: boolean;
  onDeploymentChange: () => void;
  dependencies?: typeof DEPENDENCIES;
};

export const DeploymentFailoverSection: FC<Props> = ({ dseq, canManage, onDeploymentChange, dependencies: d = DEPENDENCIES }) => {
  const isAvailable = d.useFlag("deployment_failover");
  const failoverQuery = d.useDeploymentFailoverQuery(dseq, { enabled: isAvailable });
  const movesQuery = d.useDeploymentFailoverMovesQuery(dseq, { enabled: isAvailable });
  const { mutate: updateFailover, isPending, variables } = d.useUpdateDeploymentFailoverMutation(dseq);
  const { enqueueSnackbar } = d.useSnackbar();
  const [isMoveDialogOpen, setIsMoveDialogOpen] = useState(false);
  const switchId = useId();

  const failover = failoverQuery.data;
  const loadedMoves = movesQuery.data?.moves;
  const moves = loadedMoves ?? [];
  const settledMoveIds = useRef<string[]>();
  const isNotCovered = isApiError(failoverQuery.error) && failoverQuery.error.status === 404;
  const isClosed = failover?.eligibility === "closed";
  const hasNothingToShow = isClosed && loadedMoves?.length === 0;

  useEffect(
    function refreshDeploymentOnceAMoveSettles() {
      if (!loadedMoves) return;

      const knownIds = settledMoveIds.current;
      settledMoveIds.current = loadedMoves.filter(({ status }) => status !== "moving").map(({ id }) => id);
      if (knownIds && settledMoveIds.current.some(id => !knownIds.includes(id))) onDeploymentChange();
    },
    [loadedMoves, onDeploymentChange]
  );

  if (!isAvailable || isNotCovered || hasNothingToShow) return null;

  if (!failover || (isClosed && !loadedMoves && !movesQuery.isError)) {
    return (
      <SettingsSection title="Failover">
        <SettingsCard>
          {!failover && failoverQuery.isError ? (
            <SettingsRow label="Couldn't load failover">
              <Button type="button" variant="outline" size="md" onClick={() => failoverQuery.refetch()}>
                Try again
              </Button>
            </SettingsRow>
          ) : (
            <FailoverSkeleton />
          )}
        </SettingsCard>
      </SettingsSection>
    );
  }

  const isEnabled = isPending ? variables.data.isEnabled : failover.isEnabled;
  const isEligible = failover.eligibility === "eligible";

  const switchFailover = (isOn: boolean) =>
    updateFailover(
      { dseq, data: { isEnabled: isOn } },
      {
        onError: error =>
          enqueueSnackbar(
            <Snackbar
              title={isOn ? "Couldn't turn failover on" : "Couldn't turn failover off"}
              subTitle={extractApiErrorMessage(error) ?? "Try again in a moment."}
              iconVariant="error"
            />,
            { variant: "error" }
          )
      }
    );

  return (
    <SettingsSection title="Failover">
      <SettingsCard>
        {!isClosed && (
          <SettingsRow label="Move to another provider if this one fails" htmlFor={switchId} description={<FailoverExplanation failover={failover} />}>
            <Switch
              id={switchId}
              checked={isEnabled}
              disabled={!canManage || isPending || (!isEligible && !failover.isEnabled)}
              onCheckedChange={switchFailover}
            />
          </SettingsRow>
        )}
        {canManage && movesQuery.data?.canMoveWithoutData && (
          <SettingsRow
            label="The provider is offline"
            description="This deployment's data is still on it. Wait for the provider to come back, or start the deployment on another provider without the data."
          >
            <Button type="button" variant="outline" size="md" onClick={() => setIsMoveDialogOpen(true)}>
              Move without data
            </Button>
          </SettingsRow>
        )}
        {isEligible && failover.domains.length > 0 && <d.FailoverDomains domains={failover.domains} />}
        {movesQuery.isError && (
          <SettingsRow label="Couldn't load the moves">
            <Button type="button" variant="outline" size="md" onClick={() => movesQuery.refetch()}>
              Try again
            </Button>
          </SettingsRow>
        )}
        {moves.length > 0 && <d.FailoverMoveList moves={moves} />}
      </SettingsCard>
      {isMoveDialogOpen && <d.MoveWithoutDataDialog dseq={dseq} onClose={() => setIsMoveDialogOpen(false)} />}
    </SettingsSection>
  );
};

const FailoverExplanation: FC<{ failover: DeploymentFailover }> = ({ failover: { eligibility, storesData } }) => {
  if (eligibility === "trial") {
    return (
      <>
        <Link href={UrlService.billing({ openPayment: true })} className="font-medium text-foreground underline underline-offset-2">
          Add credits
        </Link>{" "}
        to use failover. It isn&apos;t part of the trial.
      </>
    );
  }
  if (eligibility === "reservation") return "This deployment runs on your reservation, which is tied to one provider.";
  if (eligibility === "no_definition") return "Console doesn't have this deployment's configuration, so it can't start it anywhere else.";

  return (
    <>
      If the provider closes the lease or stays offline for an hour, Console starts the deployment on the nearest provider that can run it. It restarts there
      and can cost up to 25% more.
      {storesData && (
        <span className="mt-1.5 block text-foreground">
          Its stored data doesn&apos;t move. If the provider closes the lease, the deployment starts again without that data. If the provider is only offline,
          nothing moves until you say so.
        </span>
      )}
    </>
  );
};

const FailoverSkeleton: FC = () => (
  <div role="status" aria-label="Loading failover" className="flex items-center gap-4 px-[18px] py-4">
    <div className="flex-1 space-y-2">
      <Skeleton className="h-4 w-72 max-w-full" />
      <Skeleton className="h-3 w-full" />
      <Skeleton className="h-3 w-3/5" />
    </div>
    <Skeleton className="h-6 w-11 rounded-full" />
  </div>
);
