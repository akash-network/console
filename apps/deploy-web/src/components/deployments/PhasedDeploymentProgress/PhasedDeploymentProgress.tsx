"use client";

import { Button } from "@akashnetwork/ui/components";
import { cn } from "@akashnetwork/ui/utils";
import { capitalize } from "lodash";
import { ArrowRight, Check } from "lucide-react";

import { describeDepositShortfall, TOP_UP_PENDING_MESSAGE } from "@src/components/deployments/ConfigureDeployment/depositShortfall/depositShortfall";
import type { DeployFailure, DeployProgressState } from "@src/hooks/useAutoDeploymentFlow/deployPhases";

type DeploymentPhaseStatus = "pending" | "active" | "completed";

/** Upper bound for `progressPercent` — the bar fills the rounded segment up to 100%. */
const BAR_MAX_PERCENT = 100;

const CREATE_FAILED_FALLBACK_MESSAGE =
  "Something went wrong while creating your deployment. You can try again from the start, or contact support if the problem keeps happening.";

const LEASE_FAILED_FALLBACK_MESSAGE =
  "The provider couldn't start your deployment. Pick another provider from the bids you received, or try again from the start.";

const NEEDS_FUNDS_FALLBACK_MESSAGE = "Your balance doesn't cover this deployment yet. Add funds, then try again.";

const BUDGET_EXCEEDED_MESSAGE = "Starting this deployment would take the project past its monthly budget. An owner or admin can raise the budget.";

const TYPICAL_DEPLOY_MESSAGE =
  "We'll pick the best host for you. Typical deploys take 15–30 seconds. When your deployment is ready, we'll automatically redirect you.";

const WAITING_FOR_LATE_BIDS_MESSAGE =
  "Providers are busy right now, so this is taking longer than usual. We'll keep waiting and pick a provider as soon as one bids.";

type DeploymentPhase = {
  id: "creating" | "matching" | "preparing";
  label: string;
  status: DeploymentPhaseStatus;
};

type DeployProgressOverlayProps = {
  state: DeployProgressState;
  templateName: string;
  progressPercent: number;
  phases: [DeploymentPhase, DeploymentPhase, DeploymentPhase];
  onChooseProvider?: () => void;
  onTryAgain?: () => void;
  onTryAnotherProvider?: () => void;
  onContactSupport?: () => void;
  onAddFunds?: () => void;
  onViewProject?: () => void;
};

export function PhasedDeploymentProgress({
  state,
  templateName,
  progressPercent,
  phases,
  onChooseProvider,
  onTryAgain,
  onTryAnotherProvider,
  onContactSupport,
  onAddFunds,
  onViewProject
}: DeployProgressOverlayProps) {
  if (state.kind === "error") {
    return (
      <DeployErrorPanel
        templateName={templateName}
        failure={state}
        onTryAgain={onTryAgain}
        onTryAnotherProvider={onTryAnotherProvider}
        onContactSupport={onContactSupport}
        onAddFunds={onAddFunds}
        onViewProject={onViewProject}
      />
    );
  }

  const canChooseProvider = state.kind === "matching" && !!state.hasBids;
  return (
    <DeployProgressPanel
      templateName={templateName}
      progressPercent={progressPercent}
      phases={phases}
      isWaitingForLateBids={!!state.isWaitingForLateBids}
      onChooseProvider={canChooseProvider ? onChooseProvider : undefined}
    />
  );
}

type DeployErrorPanelProps = {
  templateName: string;
  failure: DeployFailure;
  onTryAgain?: () => void;
  onTryAnotherProvider?: () => void;
  onContactSupport?: () => void;
  onAddFunds?: () => void;
  onViewProject?: () => void;
};

function DeployErrorPanel({ templateName, failure, onTryAgain, onTryAnotherProvider, onContactSupport, onAddFunds, onViewProject }: DeployErrorPanelProps) {
  const { title, description } = errorCopyOf(templateName, failure);

  return (
    <div className="relative z-10 flex w-full flex-col gap-6">
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-2">
          <h1 className="text-3xl leading-9 text-foreground">{title}</h1>
          <p className="max-w-2xl text-sm leading-5 text-muted-foreground">{description}</p>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row">
          {failure.reason === "needs-funds" ? (
            <>
              <Button onClick={onAddFunds}>Add funds</Button>
              {onTryAgain && (
                <Button variant="outline" onClick={onTryAgain}>
                  Try again
                </Button>
              )}
            </>
          ) : failure.reason === "budget-exceeded" && onViewProject ? (
            <>
              <Button onClick={onViewProject}>View project</Button>
              <Button variant="outline" onClick={onTryAgain}>
                Try again
              </Button>
            </>
          ) : failure.reason === "lease-failed" && onTryAnotherProvider ? (
            <>
              <Button onClick={onTryAnotherProvider}>Try another provider</Button>
              <Button variant="outline" onClick={onTryAgain}>
                Try again
              </Button>
            </>
          ) : (
            <>
              <Button onClick={onTryAgain}>Try again</Button>
              <Button variant="outline" onClick={onContactSupport}>
                Contact support
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function errorCopyOf(templateName: string, { reason, message, shortfall }: DeployFailure): { title: string; description: string } {
  if (reason === "needs-funds") {
    return {
      title: `Add funds to deploy ${templateName}`,
      description: shortfall ? describeDepositShortfall(shortfall) : message ?? NEEDS_FUNDS_FALLBACK_MESSAGE
    };
  }
  if (reason === "top-up-pending") {
    return { title: "Your balance is being topped up", description: TOP_UP_PENDING_MESSAGE };
  }
  if (reason === "budget-exceeded") {
    return { title: "This project is at its monthly budget", description: BUDGET_EXCEEDED_MESSAGE };
  }
  return {
    title: `We couldn't deploy ${templateName}`,
    description: message ?? (reason === "lease-failed" ? LEASE_FAILED_FALLBACK_MESSAGE : CREATE_FAILED_FALLBACK_MESSAGE)
  };
}

type DeployProgressPanelProps = {
  templateName: string;
  progressPercent: number;
  phases: [DeploymentPhase, DeploymentPhase, DeploymentPhase];
  isWaitingForLateBids: boolean;
  onChooseProvider?: () => void;
};

function DeployProgressPanel({ templateName, progressPercent, phases, isWaitingForLateBids, onChooseProvider }: DeployProgressPanelProps) {
  const checkpoints = phases.map((phase, i) => ({
    at: ((i + 1) / phases.length) * BAR_MAX_PERCENT,
    status: phase.status
  }));

  return (
    <div className="relative z-10 flex w-full flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2 text-xs font-medium uppercase leading-4 text-muted-foreground">
          <span aria-hidden className="block h-2 w-2 rounded-full bg-green-400" />
          <span>Deploying</span>
        </div>

        <h1 className="text-3xl leading-9 text-foreground">Deploying {templateName}</h1>

        <p className="max-w-2xl text-sm leading-5 text-muted-foreground">{isWaitingForLateBids ? WAITING_FOR_LATE_BIDS_MESSAGE : TYPICAL_DEPLOY_MESSAGE}</p>
      </div>

      <div className="flex w-full flex-col gap-3 rounded-xl border border-border bg-card p-4">
        <div className="pr-[11px]">
          <div className="relative h-2 w-full">
            <div className="absolute inset-0 overflow-hidden rounded-full bg-secondary">
              <div
                role="progressbar"
                aria-label="Deploy progress"
                aria-valuemin={0}
                aria-valuemax={BAR_MAX_PERCENT}
                aria-valuenow={Math.round(clampPercent(progressPercent))}
                className="h-full rounded-full bg-primary"
                style={{ width: `${clampPercent(progressPercent)}%` }}
              />
            </div>

            {checkpoints.map(({ at, status }, i) => (
              <ProgressCheckpoint key={i} at={at} status={status} />
            ))}
          </div>
        </div>

        <div className="grid grid-cols-3">
          {phases.map(phase => (
            <p
              key={phase.id}
              className={cn(
                "text-right text-xs font-medium leading-5",
                phase.status === "pending" && "text-muted-foreground",
                phase.status === "active" && "text-foreground",
                phase.status === "completed" && "text-emerald-600 dark:text-emerald-400"
              )}
            >
              {phase.label}
            </p>
          ))}
        </div>
      </div>

      {onChooseProvider && (
        <div className="flex w-full flex-col items-start gap-3 rounded-xl border border-border p-4 sm:flex-row sm:items-center">
          <p className="flex-1 text-sm leading-5 text-muted-foreground">Want to choose the provider yourself?</p>

          <Button variant="outline" size="sm" className="w-full gap-2 px-3 text-xs sm:w-auto" onClick={onChooseProvider}>
            <span>Choose my provider</span>
            <ArrowRight className="h-4 w-4" />
          </Button>
        </div>
      )}
    </div>
  );
}

/** Single dot rendered on top of the progress bar at the marker position for its phase. Filled + checkmark when completed, hollow + pulsing dot when active, hollow when pending. */
function ProgressCheckpoint({ at, status }: { at: number; status: DeploymentPhaseStatus }) {
  return (
    <div className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2" style={{ left: `${at}%` }}>
      <span
        className={cn(
          "relative flex h-[22px] w-[22px] items-center justify-center rounded-full border border-primary-foreground bg-primary text-primary-foreground",
          status === "completed" ? "border-primary-foreground bg-primary text-primary-foreground" : "border-2 border-border bg-background"
        )}
        aria-label={capitalize(status)}
      >
        {status === "completed" ? (
          <Check className="h-3 w-3" strokeWidth={3} />
        ) : (
          <span className={cn("block h-2 w-2 rounded-full bg-foreground", status === "active" && "animate-pulse")} aria-hidden />
        )}
      </span>
    </div>
  );
}

/** Clamp an externally-driven percent to the bar's [0, 100] range so a bug elsewhere can't blow the layout. */
function clampPercent(percent: number) {
  return Math.max(0, Math.min(BAR_MAX_PERCENT, percent));
}
