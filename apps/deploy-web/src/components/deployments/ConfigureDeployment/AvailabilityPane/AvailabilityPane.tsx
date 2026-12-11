import type { FC, ReactNode } from "react";
import { useId } from "react";
import { Button, CustomTooltip } from "@akashnetwork/ui/components";
import { cn } from "@akashnetwork/ui/utils";
import { ArrowRightIcon, CalendarClockIcon, CircleAlertIcon, GpuIcon, InfoIcon, LoaderCircleIcon, PanelsTopLeftIcon } from "lucide-react";

import { useNotifyMe } from "@src/components/gpu-alerts/useNotifyMe/useNotifyMe";
import { WaitingForGpu } from "@src/components/gpu-alerts/WaitingForGpu/WaitingForGpu";
import { AccountSpendGate } from "@src/components/user/AccountActionGate/AccountActionGate";
import { useNetworkProviderCount } from "@src/queries/useNetworkProviderCount";
import { countNotBiddingProviders, sumAvailableGpus, useScreenedProviders } from "@src/queries/useScreenedProviders";
import type { PlacementType } from "@src/types";
import { describeGpuAvailability } from "@src/utils/providerUtils";
import { InvalidSpecReasons } from "../InvalidSpecReasons/InvalidSpecReasons";
import type { GpuAvailabilityRow, NotifiableGpuSetup } from "./gpuAvailability/gpuAvailability";
import { listGpuAvailabilityRows } from "./gpuAvailability/gpuAvailability";
import { NotBiddingNotice } from "./NotBiddingNotice/NotBiddingNotice";
import type { GpuAvailability } from "./useGpuAvailability/useGpuAvailability";
import { useGpuAvailability } from "./useGpuAvailability/useGpuAvailability";
import type { GpuQuantityAvailability } from "./useGpuQuantityAvailability/useGpuQuantityAvailability";
import { useGpuQuantityAvailability } from "./useGpuQuantityAvailability/useGpuQuantityAvailability";
import type { GpuSelectionActions } from "./useGpuSelection/useGpuSelection";
import { useGpuSelection } from "./useGpuSelection/useGpuSelection";

export const DEPENDENCIES = {
  useScreenedProviders,
  useNetworkProviderCount,
  useGpuAvailability,
  useGpuQuantityAvailability,
  useGpuSelection,
  CustomTooltip,
  InvalidSpecReasons,
  NotBiddingNotice,
  useNotifyMe,
  AccountSpendGate
};

export type BlockedAction = { label: string; onClick: () => void };

type Props = {
  sdl: string;
  placement: PlacementType;
  placementCount: number;
  isReady: boolean;
  isSubmitting: boolean;
  hasPlacementWithoutProviders: boolean;
  onChooseProvider: () => void;
  onRequestCompute: () => void;
  onRequestComputeForUnlikelyBids: () => void;
  onRequestComputeForNoFit: () => void;
  /** Holds the provider choice back while set and shows why; a click still reaches `onChooseProvider`, which reports the attempt. */
  blockedReason?: string;
  blockedAction?: BlockedAction;
  dependencies?: typeof DEPENDENCIES;
};

export const AvailabilityPane: FC<Props> = ({
  sdl,
  placement,
  placementCount,
  isReady,
  isSubmitting,
  hasPlacementWithoutProviders,
  onChooseProvider,
  onRequestCompute,
  onRequestComputeForUnlikelyBids,
  onRequestComputeForNoFit,
  blockedReason,
  blockedAction,
  dependencies: d = DEPENDENCIES
}) => {
  const headingId = useId();
  const blockedReasonId = useId();
  const screened = d.useScreenedProviders({ sdl, placementName: placement.name, regions: placement.regions });
  const network = d.useNetworkProviderCount();
  const gpuAvailability = d.useGpuAvailability(placement);
  const gpuQuantities = d.useGpuQuantityAvailability(placement);
  const gpuSelection = d.useGpuSelection(placement.id);
  const scope = placementCount > 1 ? "this placement" : "your deployment";
  const notifyMe = d.useNotifyMe();
  const isGpuWhyNothingFits =
    !screened.isLoading && !screened.isInvalid && !screened.isError && screened.providers.length === 0 && (gpuAvailability.noGpuCount ?? 0) > 0;
  const notifiableGpu = notifyMe.isEnabled && isGpuWhyNothingFits ? gpuAvailability.notifiableGpu : null;
  const canSourceNoFit = gpuAvailability.requestsGpu;
  const notBiddingCount = screened.isLoading || screened.isInvalid ? 0 : countNotBiddingProviders(screened.providers);
  const biddingAlternative = gpuAvailability.biddingAlternatives.find(({ vendor, name }) => gpuSelection.canSelect({ kind: "model", vendor, name }));

  return (
    <section aria-labelledby={headingId} className="flex h-full min-h-0 flex-col">
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-zinc-300 px-4 dark:border-zinc-700">
        <h2 id={headingId} className="font-mono text-sm font-medium uppercase text-muted-foreground">
          Providers
        </h2>
        <span className="text-xs text-muted-foreground">Live view</span>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="mx-auto max-w-[720px] space-y-4">
          {placementCount > 1 && (
            <p className="font-mono text-xs text-muted-foreground">
              {placement.name} · {placement.regions?.join(", ") || "Any region"}
            </p>
          )}
          <ProviderCountCard screened={screened} networkCount={network.count} scope={scope} InvalidSpecReasons={d.InvalidSpecReasons} />
          {notBiddingCount > 0 && (
            <d.NotBiddingNotice
              notBiddingCount={notBiddingCount}
              providerCount={screened.providers.length}
              biddingAlternative={
                biddingAlternative && {
                  label: biddingAlternative.label,
                  biddingProviderCount: biddingAlternative.biddingProviderCount,
                  onSwitch: () => gpuSelection.select({ kind: "model", vendor: biddingAlternative.vendor, name: biddingAlternative.name }, "not_bidding_notice")
                }
              }
              onRequestCompute={onRequestComputeForUnlikelyBids}
            />
          )}
          {!screened.isInvalid && !screened.isError && (
            <GpuAvailabilityCard
              gpuAvailability={gpuAvailability}
              quantities={gpuQuantities}
              requestedCount={screened.isLoading ? null : screened.providers.length}
              requestedGpuCount={screened.isLoading || !gpuAvailability.requestsGpu ? null : sumAvailableGpus(screened.providers)}
              networkCount={network.count}
              gpuSelection={gpuSelection}
              CustomTooltip={d.CustomTooltip}
            />
          )}
        </div>
      </div>
      <footer className="shrink-0 border-t border-zinc-300 p-4 dark:border-zinc-700">
        <div className="mx-auto max-w-[720px] space-y-3">
          {!isReady && <p className="text-sm text-muted-foreground">Add a container image and hardware to every service to deploy.</p>}
          {blockedReason && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <p id={blockedReasonId} className="flex items-center gap-1.5 text-sm text-destructive">
                <CircleAlertIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                {blockedReason}
              </p>
              {blockedAction && (
                <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={blockedAction.onClick}>
                  {blockedAction.label}
                </Button>
              )}
            </div>
          )}
          {hasPlacementWithoutProviders && notifiableGpu && (
            <NotifyNoFitCard placementCount={placementCount} gpu={notifiableGpu} notifyMe={notifyMe} onReserve={onRequestComputeForNoFit} />
          )}
          {hasPlacementWithoutProviders && !notifiableGpu && canSourceNoFit && (
            <NoFitCard placementCount={placementCount} onRequest={onRequestComputeForNoFit} />
          )}
          {hasPlacementWithoutProviders && !notifiableGpu && !canSourceNoFit && (
            <p className="text-sm text-muted-foreground">{describeNoFit(placementCount)} Change the resources or widen the region.</p>
          )}
          <div className="grid grid-cols-[repeat(auto-fit,minmax(15rem,1fr))] gap-3">
            <FooterAction
              variant="outline"
              icon={<CalendarClockIcon className="h-5 w-5" />}
              title="Reserve capacity"
              subtitle="Get a quote"
              onClick={onRequestCompute}
            />
            <d.AccountSpendGate>
              <FooterAction
                variant="default"
                icon={<PanelsTopLeftIcon className="h-5 w-5" />}
                title="Choose a provider"
                subtitle="Compare live bids yourself"
                disabled={isSubmitting || hasPlacementWithoutProviders}
                blockedReasonId={blockedReason ? blockedReasonId : undefined}
                onClick={onChooseProvider}
              />
            </d.AccountSpendGate>
          </div>
        </div>
      </footer>
    </section>
  );
};

function describeNoFit(placementCount: number): string {
  return placementCount > 1 ? "No provider can host every placement right now." : "No provider can host this configuration right now.";
}

function NoFitCard({ placementCount, onRequest }: { placementCount: number; onRequest: () => void }) {
  const titleId = useId();

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3 rounded-lg border border-foreground p-4">
      <p className="text-sm text-muted-foreground">{describeNoFit(placementCount)}</p>
      <div className="flex flex-col gap-1">
        <h3 id={titleId} className="text-base font-semibold">
          We can source this for you
        </h3>
        <p className="text-sm text-muted-foreground">
          Tell us the hardware you need and we&apos;ll come back with offers from providers we work with. Your configuration is already filled in.
        </p>
      </div>
      <Button type="button" onClick={onRequest} className="gap-2 self-start">
        Request this hardware
        <ArrowRightIcon className="h-4 w-4" aria-hidden="true" />
      </Button>
      <p className="text-xs text-muted-foreground">You can also lower a hardware requirement or widen the region.</p>
    </section>
  );
}

function NotifyNoFitCard({
  placementCount,
  gpu,
  notifyMe,
  onReserve
}: {
  placementCount: number;
  gpu: NotifiableGpuSetup;
  notifyMe: ReturnType<typeof DEPENDENCIES.useNotifyMe>;
  onReserve: () => void;
}) {
  const waiting = notifyMe.findEntry(gpu);

  return (
    <section aria-label="Get notified when this GPU is available" className="flex flex-col gap-3 rounded-lg border border-foreground p-4">
      <p className="text-sm text-muted-foreground">{describeNoFit(placementCount)}</p>
      {waiting ? (
        <WaitingForGpu
          placeInLine={waiting.placeInLine}
          waitingGpuCount={waiting.gpuCount}
          gpuCount={gpu.gpuCount}
          isPending={notifyMe.isPending}
          onSwitch={() => notifyMe.notify(gpu, "no_fit")}
        />
      ) : (
        <Button type="button" disabled={notifyMe.isPending} onClick={() => notifyMe.notify(gpu, "no_fit")} className="gap-2 self-start">
          Notify me when available
        </Button>
      )}
      <Button type="button" variant="link" onClick={onReserve} className="h-auto justify-start p-0 text-xs">
        Need it guaranteed? Reserve capacity
      </Button>
      <p className="text-xs text-muted-foreground">You can also lower a hardware requirement or widen the region.</p>
    </section>
  );
}

type FooterActionProps = {
  variant: "default" | "outline";
  icon: ReactNode;
  title: string;
  subtitle: string;
  disabled?: boolean;
  blockedReasonId?: string;
  onClick: () => void;
};

function FooterAction({ variant, icon, title, subtitle, disabled, blockedReasonId, onClick }: FooterActionProps) {
  const subtitleId = useId();

  return (
    <Button
      type="button"
      variant={variant}
      data-variant={variant}
      aria-label={title}
      aria-describedby={blockedReasonId ? `${subtitleId} ${blockedReasonId}` : subtitleId}
      aria-disabled={blockedReasonId ? true : undefined}
      disabled={disabled}
      onClick={onClick}
      className="group h-auto justify-start gap-3 whitespace-normal rounded-lg p-3 text-left aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-[disabled='true']:pointer-events-auto"
    >
      <span
        aria-hidden="true"
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-muted text-foreground group-data-[variant=default]:bg-primary-foreground/15 group-data-[variant=default]:text-primary-foreground"
      >
        {icon}
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-base font-semibold">{title}</span>
        <span id={subtitleId} className="text-xs font-normal opacity-80">
          {subtitle}
        </span>
      </span>
    </Button>
  );
}

type ProviderCountCardProps = {
  screened: ReturnType<typeof DEPENDENCIES.useScreenedProviders>;
  networkCount: number | null;
  scope: string;
  InvalidSpecReasons: typeof DEPENDENCIES.InvalidSpecReasons;
};

function ProviderCountCard({ screened, networkCount, scope, InvalidSpecReasons }: ProviderCountCardProps) {
  if (screened.isInvalid) {
    return (
      <AvailabilityCard>
        <p className="text-sm font-medium">No providers to show yet</p>
        <InvalidSpecReasons />
      </AvailabilityCard>
    );
  }
  if (screened.isError && screened.providers.length === 0) {
    return (
      <AvailabilityCard>
        <p role="alert" className="text-sm text-muted-foreground">
          Couldn&apos;t check providers right now. The count comes back when the network answers.
        </p>
      </AvailabilityCard>
    );
  }
  if (screened.isLoading) {
    return (
      <AvailabilityCard>
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <LoaderCircleIcon className="h-4 w-4 animate-spin" aria-hidden="true" />
          Checking providers…
        </p>
      </AvailabilityCard>
    );
  }

  const eligibleCount = screened.providers.length;
  const eligibleShare = networkCount ? Math.min(1, eligibleCount / networkCount) : 0;

  return (
    <AvailabilityCard>
      <div className="flex items-start justify-between gap-2">
        <p className="flex items-baseline gap-2">
          <span className="font-mono text-4xl font-semibold">{eligibleCount}</span>
          <span className="text-sm text-muted-foreground">
            {eligibleCount === 1 ? "provider" : "providers"} can host {scope}
          </span>
        </p>
        {screened.isRefreshing && (
          <span role="status" className="flex items-center gap-1 text-xs text-muted-foreground">
            <LoaderCircleIcon className="h-3 w-3 animate-spin" aria-hidden="true" />
            Updating
          </span>
        )}
      </div>
      {networkCount !== null && (
        <div className="space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
          <div className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
            <div className="h-full rounded-full bg-primary" style={{ width: `${eligibleShare * 100}%` }} />
          </div>
          <div className="flex items-center justify-between gap-2 font-mono text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-sm bg-primary" aria-hidden="true" />
              eligible
            </span>
            <span>
              {networkCount} {networkCount === 1 ? "provider" : "providers"} on the network
            </span>
          </div>
        </div>
      )}
    </AvailabilityCard>
  );
}

type GpuAvailabilityCardProps = {
  gpuAvailability: GpuAvailability;
  quantities: GpuQuantityAvailability[];
  requestedCount: number | null;
  requestedGpuCount: number | null;
  networkCount: number | null;
  gpuSelection: GpuSelectionActions;
  CustomTooltip: typeof DEPENDENCIES.CustomTooltip;
};

/** The column labels and every row share these columns, so each count lines up under its label. */
const GPU_ROW_COLUMNS = "grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_4.5rem_2.5rem] items-center gap-3 border border-transparent px-2";

const SELECTABLE_FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function GpuAvailabilityCard({
  gpuAvailability,
  quantities,
  requestedCount,
  requestedGpuCount,
  networkCount,
  gpuSelection,
  CustomTooltip
}: GpuAvailabilityCardProps) {
  const listId = useId();
  const { requestedLabel, alternatives, noGpuCount, isChecking, noOtherModelFits } = gpuAvailability;
  const rows = listGpuAvailabilityRows({ requestedLabel, alternatives, noGpuCount, requestedCount, requestedGpuCount, networkCount });

  return (
    <AvailabilityCard>
      <div className="flex items-center gap-2">
        <GpuIcon className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <h3 className="text-sm font-semibold">GPU availability</h3>
        <span className="ml-auto flex">
          <CustomTooltip title="Each row shows how many providers could host this configuration if you switched to that model and kept everything else the same, and how many of those GPUs they have free for it. Each quantity tile does the same for that number of GPUs. Pick a model or quantity to apply it.">
            <InfoIcon className="h-3.5 w-3.5 cursor-help text-muted-foreground" aria-label="How these counts work" />
          </CustomTooltip>
        </span>
      </div>
      <div className="space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
        <div className={cn(GPU_ROW_COLUMNS, "font-mono text-[11px] uppercase tracking-wider text-muted-foreground")}>
          <p id={listId} className="col-span-2">
            If you switch model
          </p>
          <span aria-hidden="true" className="text-right">
            Providers
          </span>
          <span aria-hidden="true" className="text-right">
            GPUs
          </span>
        </div>
        <ul aria-labelledby={listId} className="space-y-1">
          {rows.map(row => {
            const { selection } = row;
            return (
              <GpuRow key={row.key} row={row} onSelect={selection && gpuSelection.canSelect(selection) ? () => gpuSelection.select(selection) : undefined} />
            );
          })}
        </ul>
        {isChecking && alternatives.length === 0 && (
          <p role="status" className="flex items-center gap-2 px-2 text-xs text-muted-foreground">
            <LoaderCircleIcon className="h-3 w-3 animate-spin" aria-hidden="true" />
            Checking other models…
          </p>
        )}
        {noOtherModelFits && <p className="px-2 text-xs text-muted-foreground">No other GPU model fits this configuration.</p>}
      </div>
      {quantities.length > 0 && (
        <GpuQuantityTiles
          requestedLabel={requestedLabel}
          quantities={quantities}
          onSelectGpuCount={gpuSelection.canSelectGpuCount ? gpuSelection.selectGpuCount : undefined}
        />
      )}
    </AvailabilityCard>
  );
}

type GpuQuantityTilesProps = {
  requestedLabel: string;
  quantities: GpuQuantityAvailability[];
  onSelectGpuCount?: (gpuCount: number) => void;
};

const QUANTITY_TILE = "block w-full space-y-0.5 rounded-md border px-1.5 py-2 text-center";
const CURRENT_QUANTITY_TILE = cn(QUANTITY_TILE, "border-foreground bg-muted");
const READ_ONLY_QUANTITY_TILE = cn(QUANTITY_TILE, "border-zinc-200 dark:border-zinc-800");
const SELECTABLE_QUANTITY_TILE = cn(QUANTITY_TILE, SELECTABLE_FOCUS_RING, "border-zinc-200 transition-colors hover:border-foreground dark:border-zinc-800");

function GpuQuantityTiles({ requestedLabel, quantities, onSelectGpuCount }: GpuQuantityTilesProps) {
  const headingId = useId();

  return (
    <div className="space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
      <p id={headingId} className="px-2 font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
        Providers by quantity · {requestedLabel}
      </p>
      <ul aria-labelledby={headingId} className="grid grid-cols-4 gap-2">
        {quantities.map(quantity => (
          <li key={quantity.gpuCount} aria-current={quantity.isCurrent || undefined}>
            {quantity.isCurrent ? (
              <span className={CURRENT_QUANTITY_TILE}>
                <GpuQuantityTileContent quantity={quantity} />
              </span>
            ) : !onSelectGpuCount ? (
              <span className={READ_ONLY_QUANTITY_TILE}>
                <GpuQuantityTileContent quantity={quantity} />
              </span>
            ) : (
              <button
                type="button"
                title={`Set GPU quantity to ${quantity.gpuCount}×`}
                onClick={() => onSelectGpuCount(quantity.gpuCount)}
                className={SELECTABLE_QUANTITY_TILE}
              >
                <GpuQuantityTileContent quantity={quantity} />
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function GpuQuantityTileContent({ quantity }: { quantity: GpuQuantityAvailability }) {
  return (
    <>
      <span className="block font-mono text-sm font-semibold">{quantity.gpuCount}× GPU</span>
      <QuantityProviderCount providerCount={quantity.providerCount} />
    </>
  );
}

function QuantityProviderCount({ providerCount }: Pick<GpuQuantityAvailability, "providerCount">) {
  if (providerCount === null) {
    return (
      <span className="block text-xs text-muted-foreground">
        <span aria-hidden="true">…</span>
        <span className="sr-only">Checking</span>
      </span>
    );
  }

  return (
    <span className="block text-xs text-muted-foreground">
      <span className="font-mono font-semibold text-foreground">{providerCount}</span> {providerCount === 1 ? "provider" : "providers"}
    </span>
  );
}

const GPU_ROW = cn(GPU_ROW_COLUMNS, "w-full rounded-md py-1.5 text-left font-mono text-xs");
const SELECTABLE_GPU_ROW = cn(GPU_ROW, SELECTABLE_FOCUS_RING, "transition-colors hover:bg-muted/60");
const READ_ONLY_GPU_ROW = cn(
  GPU_ROW,
  "group-aria-[current=true]:border-zinc-300 group-aria-[current=true]:bg-muted group-aria-[current=true]:font-semibold dark:group-aria-[current=true]:border-zinc-700"
);

function GpuRow({ row, onSelect }: { row: GpuAvailabilityRow; onSelect?: () => void }) {
  return (
    <li aria-current={row.isCurrent || undefined} className="group">
      {onSelect ? (
        <button
          type="button"
          title={row.selection?.kind === "no-gpu" ? "Remove the GPU" : `Switch to ${row.label}`}
          onClick={onSelect}
          className={SELECTABLE_GPU_ROW}
        >
          <GpuRowCells row={row} />
        </button>
      ) : (
        <span className={READ_ONLY_GPU_ROW}>
          <GpuRowCells row={row} />
        </span>
      )}
    </li>
  );
}

function GpuRowCells({ row }: { row: GpuAvailabilityRow }) {
  return (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="truncate">{row.label}</span>
        {row.isCurrent && <span className="shrink-0 rounded bg-foreground px-1.5 py-0.5 text-[10px] uppercase text-background">Current</span>}
      </span>
      <span className="h-2 overflow-hidden rounded-full bg-muted group-aria-[current=true]:bg-background" aria-hidden="true">
        <span className="block h-full rounded-full bg-muted-foreground/40 group-aria-[current=true]:bg-foreground" style={{ width: `${row.share * 100}%` }} />
      </span>
      <GpuRowCounts providerCount={row.providerCount} gpuCount={row.gpuCount} />
    </>
  );
}

function GpuRowCounts({ providerCount, gpuCount }: Pick<GpuAvailabilityRow, "providerCount" | "gpuCount">) {
  if (providerCount === null) {
    return (
      <>
        <span aria-hidden="true" className="text-right">
          …
        </span>
        <span aria-hidden="true" className="text-right">
          …
        </span>
        <span className="sr-only">Checking</span>
      </>
    );
  }

  return (
    <>
      <span aria-hidden="true" className="text-right">
        {providerCount}
      </span>
      <span aria-hidden="true" className="text-right">
        {gpuCount ?? "–"}
      </span>
      <span className="sr-only">{describeGpuAvailability(providerCount, gpuCount)}</span>
    </>
  );
}

function AvailabilityCard({ children }: { children: ReactNode }) {
  return <div className="space-y-3 rounded-lg border border-zinc-300 bg-card p-4 dark:border-zinc-700">{children}</div>;
}
