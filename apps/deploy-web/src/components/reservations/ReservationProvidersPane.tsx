"use client";
import type { FC } from "react";
import { useId } from "react";
import { Badge, Button } from "@akashnetwork/ui/components";
import { cn } from "@akashnetwork/ui/utils";
import { CircleAlertIcon, ServerIcon } from "lucide-react";

import type { BlockedAction } from "@src/components/deployments/ConfigureDeployment/AvailabilityPane/AvailabilityPane";
import { AccountSpendGate } from "@src/components/user/AccountActionGate/AccountActionGate";
import type { FittingProvider, ReservedProviderPick } from "./ReservationDeployContext";
import { useReservedProviderNames } from "./useReservedProviderNames";

export const DEPENDENCIES = { AccountSpendGate, useReservedProviderNames };

type Props = {
  pick: ReservedProviderPick;
  isReady: boolean;
  isDeployDisabled: boolean;
  onDeploy: () => void;
  blockedReason?: string;
  blockedAction?: BlockedAction;
  dependencies?: typeof DEPENDENCIES;
};

/** Replaces the live availability view while deploying on a reservation; Deploy asks for bids and picks the reservation's provider. */
export const ReservationProvidersPane: FC<Props> = ({
  pick,
  isReady,
  isDeployDisabled,
  onDeploy,
  blockedReason,
  blockedAction,
  dependencies: d = DEPENDENCIES
}) => {
  const headingId = useId();
  const { providers, picked, request, isAutoPicked, choose } = pick;
  const fittingCount = providers.filter(provider => provider.fits).length;
  const names = d.useReservedProviderNames(providers.map(provider => provider.address));

  return (
    <section aria-labelledby={headingId} className="flex h-full min-h-0 flex-col">
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-zinc-300 px-4 dark:border-zinc-700">
        <h2 id={headingId} className="font-mono text-sm font-medium uppercase text-muted-foreground">
          Providers
        </h2>
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <ServerIcon className="h-3.5 w-3.5" aria-hidden="true" />
          From your reservation
        </span>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="mx-auto flex max-w-[720px] flex-col gap-4">
          <div className="flex items-baseline gap-3 rounded-xl border p-5">
            <span className="text-4xl font-bold leading-none tracking-tight">{fittingCount}</span>
            <span className="text-sm text-muted-foreground">
              of your {providers.length} reserved {providers.length === 1 ? "provider" : "providers"} can run {describeRequest(request.units, request.models)}
            </span>
            <Badge variant="outline" className="ml-auto shrink-0">
              Preview data
            </Badge>
          </div>
          <div role="radiogroup" aria-label="Provider" className="flex flex-col gap-2.5">
            {providers.map(provider => (
              <ProviderOption
                key={provider.reservationId}
                provider={provider}
                name={names.name(provider.address)}
                isPicked={provider.address === picked?.address}
                isAutoPicked={isAutoPicked && provider.address === picked?.address}
                onPick={() => choose(provider.address)}
              />
            ))}
          </div>
          <p className="text-sm text-muted-foreground">{describePickNote(fittingCount, isAutoPicked, picked, picked ? names.name(picked.address) : "")}</p>
        </div>
      </div>
      <footer className="shrink-0 border-t border-zinc-300 p-4 dark:border-zinc-700">
        <div className="mx-auto flex max-w-[720px] items-center justify-between gap-4 rounded-xl border p-4">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate font-semibold">{picked ? `Deploy on ${names.name(picked.address)}` : "Pick a provider"}</span>
            {blockedReason ? (
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="flex items-center gap-1.5 text-sm text-destructive">
                  <CircleAlertIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {blockedReason}
                </span>
                {blockedAction && (
                  <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={blockedAction.onClick}>
                    {blockedAction.label}
                  </Button>
                )}
              </span>
            ) : (
              <span className="text-sm text-muted-foreground">
                {isReady
                  ? "Deploy asks this provider for a bid and picks it. It pays as usual until reservation billing is live."
                  : "Add a container image and hardware to every service to deploy."}
              </span>
            )}
          </div>
          <d.AccountSpendGate>
            <Button type="button" onClick={onDeploy} disabled={!picked || !isReady || isDeployDisabled}>
              Deploy
            </Button>
          </d.AccountSpendGate>
        </div>
      </footer>
    </section>
  );
};

function ProviderOption({
  provider,
  name,
  isPicked,
  isAutoPicked,
  onPick
}: {
  provider: FittingProvider;
  name: string;
  isPicked: boolean;
  isAutoPicked: boolean;
  onPick: () => void;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-start gap-3 rounded-lg border p-4",
        isPicked && "border-foreground ring-1 ring-foreground",
        !provider.fits && "cursor-not-allowed opacity-55"
      )}
    >
      <input type="radio" name="reserved-provider" className="mt-1" checked={isPicked} disabled={!provider.fits} onChange={onPick} />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="break-all text-sm font-semibold">{name}</span>
        <span className="text-xs text-muted-foreground">{provider.features.join(" · ")}</span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1 text-right text-sm text-muted-foreground">
        {isAutoPicked && <Badge variant="secondary">Picked for you</Badge>}
        {provider.fits ? `${provider.free} of ${provider.reserved} ${provider.gpuModel} free` : `Can't run this here`}
      </span>
    </label>
  );
}

function describeRequest(units: number, models: string[]): string {
  if (units === 0) return "this deployment";
  return `${units}× ${models.length > 0 ? models.join(" / ").toUpperCase() : "GPU"}`;
}

function describePickNote(fittingCount: number, isAutoPicked: boolean, picked: FittingProvider | undefined, pickedName: string): string {
  if (fittingCount === 0) return "None of your reserved providers can run this. Change the GPUs, or request more capacity for your reservation.";
  if (isAutoPicked && picked) return `Only ${pickedName} can run this in your reservation, so it's chosen for you.`;
  return "Pick where it runs. Every provider in your reservation costs the same.";
}
