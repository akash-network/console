"use client";
import type { ComponentProps, FC, ReactNode } from "react";
import { useState } from "react";
import {
  Badge,
  Button,
  DialogV2,
  DialogV2Body,
  DialogV2Content,
  DialogV2Description,
  DialogV2Footer,
  DialogV2Header,
  DialogV2Title,
  Snackbar,
  Spinner
} from "@akashnetwork/ui/components";
import { ArrowRight, CircleCheck, LoaderCircle, LockIcon, Rocket, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useSnackbar } from "notistack";

import { useReservationDeploy } from "@src/components/reservations/ReservationDeployContext";
import { describeHardware } from "@src/components/reservations/reservationFormat";
import { useTabReservationId } from "@src/components/reservations/useTabReservationId";
import { PricePerTimeUnit } from "@src/components/shared/PricePerTimeUnit";
import { useAddCredits } from "@src/hooks/useAddCredits";
import { useRuntimeLimitCeiling } from "@src/hooks/useRuntimeLimitCeiling";
import { useDeploymentSettingQuery, useUpdateDeploymentSettingMutation } from "@src/queries/deploymentSettingsQuery";
import type { AddCreditsRequest } from "@src/store/addCreditsStore";
import type { AppError, PlacementType } from "@src/types";
import { parseBidId } from "@src/utils/bids/bidId";
import { extractErrorMessage } from "@src/utils/errorUtils";
import { PRICE_DISPLAY_PRECISION, udenomToDenom } from "@src/utils/mathHelpers";
import { UrlService } from "@src/utils/urlUtils";
import { useTrialGate } from "../ConfigurationPane/HardwareSection/useTrialGate/useTrialGate";
import { useDeploymentHasGpu } from "../DeploymentResourceSummary/useDeploymentResourceSummary";
import { formatUsd } from "../depositShortfall/depositShortfall";
import { FundingImpactReviewSection } from "./FundingImpactReviewSection";
import { RuntimeLimitReviewSection } from "./RuntimeLimitReviewSection";
import type { FundingImpactState, TrialShortfall } from "./useFundingImpact";
import { useFundingImpact } from "./useFundingImpact";
import type { ReviewRow } from "./useReviewRows";
import { useReviewRows } from "./useReviewRows";

export const DEPENDENCIES = {
  useReviewRows,
  PricePerTimeUnit,
  useDeploymentHasGpu,
  useFundingImpact,
  FundingImpactReviewSection,
  RuntimeLimitReviewSection,
  useTrialGate,
  useAddCredits,
  useRuntimeLimitCeiling,
  useDeploymentSettingQuery,
  useUpdateDeploymentSettingMutation,
  useSnackbar,
  Snackbar,
  useReservationDeploy,
  useTabReservationId
};

interface Props {
  open: boolean;
  isDeploying: boolean;
  isDeployTakingLong: boolean;
  /** False while a step of the deploy still runs in this page and would stop when it closes. */
  continuesWithoutPage: boolean;
  dseq: string | null;
  placements: PlacementType[];
  selections: Record<string, string>;
  /** The requested runtime limit in hours; undefined means no limit. Owned by the form so it survives a draft reload. */
  runtimeLimitHours: number | undefined;
  onRuntimeLimitHoursChange: (value: number | undefined) => void;
  onConfirm: () => void;
  /** Receives the funding state the review showed, or null while it was still unknown. */
  onBack: (fundingState: FundingImpactState | null, shown: { needsCreditsForGpu: boolean }) => void;
  /** Re-sends the deploy for the same deployment and never creates another, since the slow request may still lease this one. */
  onRetryDeploy: () => void;
  onBackToBids: () => void;
  dependencies?: typeof DEPENDENCIES;
}

/**
 * Built on DialogV2 (the bordered header/body/footer chrome) so it reads as a sibling of the
 * other configure-flow modals (LogsCard, ExposePortsCard, …) rather than a one-off.
 */
export const ReviewAndDeployModal: FC<Props> = ({
  open,
  isDeploying,
  isDeployTakingLong,
  continuesWithoutPage,
  dseq,
  placements,
  selections,
  runtimeLimitHours,
  onRuntimeLimitHoursChange,
  onConfirm,
  onBack,
  onRetryDeploy,
  onBackToBids,
  dependencies: d = DEPENDENCIES
}) => {
  const { rows, pricedCount, totalCount } = d.useReviewRows({ dseq, placements, selections });
  /** Match the marketplace's cost unit: hourly for GPU (meaningful at that scale), monthly for CPU-only (so a cheap deployment reads as e.g. `$30/month` rather than rounding to `$0.00/hr`). */
  const showAsHourly = d.useDeploymentHasGpu();
  const reservation = d.useReservationDeploy()?.reservation;
  const selectedBidIds = Object.values(selections);
  const isOnReservedProvider =
    !!reservation && selectedBidIds.length > 0 && selectedBidIds.every(bidId => parseBidId(bidId).provider === reservation.providerAddress);
  /** Only a deploy whose calls name the reservation is paid from its wallet. */
  const isPaidByReservation = d.useTabReservationId() === reservation?.id;
  const isIncludedInReservation = isOnReservedProvider && isPaidByReservation;
  const { enqueueSnackbar } = d.useSnackbar();
  const updateSetting = d.useUpdateDeploymentSettingMutation({ dseq: dseq ?? "" });
  /** Runtime limits need a provisioned wallet to store a setting against, so the submitted value is gated too, not just the control. */
  const { isWalletReady: isRuntimeLimitOffered, isGpuLocked } = d.useTrialGate();
  const openAddCredits = d.useAddCredits();
  /** A trial sees GPU bids so it knows what is available before paying, and pays here, where the lease would otherwise be refused. */
  const needsCreditsForGpu = isGpuLocked && showAsHourly;
  const { maxInitialHours } = d.useRuntimeLimitCeiling();
  const effectiveRuntimeLimitHours = isRuntimeLimitOffered && runtimeLimitHours ? Math.min(runtimeLimitHours, maxInitialHours) : undefined;
  /**
   * Read only while a limit is on offer. Without a wallet nothing here may touch the stored setting,
   * so a deployment nobody asked to limit cannot have one removed, and a read that fails cannot block a
   * deploy that never involved a limit.
   */
  const storedSetting = d.useDeploymentSettingQuery({ dseq: isRuntimeLimitOffered && dseq ? dseq : "" });
  /** The limit already stored for this dseq, which an earlier confirm may have written. */
  const storedRuntimeLimitHours = storedSetting.data?.runtimeLimitHours ?? undefined;
  const isStoredRuntimeLimitLoading = storedSetting.isFetching;
  const isStoredRuntimeLimitUnknown = !!storedSetting.error;
  /**
   * The switch's own state, kept here rather than in the section: an emptied hours field reports no limit,
   * and without knowing the switch is still on there is no way to tell that apart from a user who wants
   * none. A limit half entered blocks the deploy, since deploying it as always-on funding is the opposite
   * of what the switch says.
   */
  const [isRuntimeLimitOn, setIsRuntimeLimitOn] = useState(runtimeLimitHours !== undefined);
  const isRuntimeLimitIncomplete = isRuntimeLimitOffered && isRuntimeLimitOn && runtimeLimitHours === undefined;
  const fundingImpact = d.useFundingImpact({ rows, runtimeLimitHours: effectiveRuntimeLimitHours });
  const isCoveredByTrial = fundingImpact.kind === "visible" && fundingImpact.state === "trial";
  const isCoveredWithoutCard = fundingImpact.kind === "visible" && fundingImpact.state === "no-payment-method" && !isIncludedInReservation;
  const trialShortfall = fundingImpact.kind === "visible" ? fundingImpact.trialShortfall : null;
  const goBack = () => onBack(fundingImpact.kind === "visible" ? fundingImpact.state : null, { needsCreditsForGpu });
  /**
   * Only deployable once every placement is selected and still has a live (priced) bid: a closed or stale
   * bid leaves a row unpriced and would fail at create-lease.
   */
  const isEveryPlacementPriced = totalCount > 0 && rows.length === totalCount && pricedCount === totalCount;
  const canConfirm = isEveryPlacementPriced && !isRuntimeLimitIncomplete && !isStoredRuntimeLimitLoading;
  const hourlyPriceUsd = isEveryPlacementPriced && fundingImpact.kind === "visible" ? fundingImpact.dailyCostUsd / HOURS_PER_DAY : undefined;
  const trialGpu = needsCreditsForGpu ? { hourlyPriceUsd } : undefined;
  const preventDefault = (e: Event) => e.preventDefault();

  /**
   * The limit is stored on the deployment before any lease exists, so the countdown can anchor at lease
   * start. A failed patch blocks the deploy rather than deploying without the limit the user asked for:
   * the deployment would then run unbounded, which is the opposite of what they chose.
   *
   * A failed deploy drops back to the marketplace on the same deployment, so a second confirm reconciles
   * against what is already stored: the API only ever raises a limit, so turning one off or lowering it is
   * a removal followed by the new value. The comparison reads the stored row rather than remembering what
   * this component wrote, because the dseq and the requested limit both outlive the component: the dseq
   * sits in the URL and the limit in the saved draft, so a reload would otherwise read a stored limit as
   * none and send a lowering the API rejects.
   *
   * A read that failed leaves the stored limit unknown, and a removal first is the one sequence that lands
   * correctly whatever it holds.
   *
   * The pair is not atomic, so a removal that lands before the write fails leaves the deployment with no
   * limit; confirming again reconciles from there, and the message says so rather than implying nothing
   * changed. Nothing is funded in the meantime, since the deploy is blocked and no lease exists yet.
   */
  const confirmAndDeploy = async () => {
    if (dseq && isRuntimeLimitOffered && (isStoredRuntimeLimitUnknown || storedRuntimeLimitHours !== effectiveRuntimeLimitHours)) {
      let hasRemovedStoredLimit = false;

      try {
        const mustRemoveStoredLimitFirst =
          isStoredRuntimeLimitUnknown ||
          (storedRuntimeLimitHours !== undefined && (effectiveRuntimeLimitHours === undefined || effectiveRuntimeLimitHours < storedRuntimeLimitHours));

        if (mustRemoveStoredLimitFirst) {
          await updateSetting.mutateAsync({ runtimeLimitHours: null });
          hasRemovedStoredLimit = true;
        }

        if (effectiveRuntimeLimitHours !== undefined) {
          await updateSetting.mutateAsync({ runtimeLimitHours: effectiveRuntimeLimitHours });
        }
      } catch (error) {
        enqueueSnackbar(
          <d.Snackbar
            title={hasRemovedStoredLimit ? "Runtime limit removed but not replaced" : "Couldn't set the runtime limit"}
            subTitle={extractErrorMessage(error as AppError)}
            iconVariant="error"
          />,
          { variant: "error" }
        );
        return;
      }
    }

    onConfirm();
  };

  return (
    <DialogV2 open={open} onOpenChange={isOpen => (!isOpen ? goBack() : undefined)}>
      <DialogV2Content className="max-w-2xl" onEscapeKeyDown={preventDefault} onInteractOutside={preventDefault} hideCloseButton>
        <DialogV2Header>
          <DialogV2Title>Review and deploy</DialogV2Title>
          <DialogV2Description>Review your provider selections for each placement before deploying.</DialogV2Description>
        </DialogV2Header>

        <DialogV2Body className="space-y-4">
          {needsCreditsForGpu && <GpuNeedsCreditsNotice />}
          {isCoveredByTrial && !needsCreditsForGpu && (
            <CoverageNotice title="Covered by your free trial credit">
              Confirming uses trial credit and needs no payment. Trial deployments close automatically after {fundingImpact.trialDurationHours} hours.
            </CoverageNotice>
          )}
          {isCoveredWithoutCard && !needsCreditsForGpu && (
            <CoverageNotice title="Covered by your credits">You don&apos;t need a card to confirm.</CoverageNotice>
          )}
          {trialShortfall && !needsCreditsForGpu && (
            <TrialShortfallNotice shortfall={trialShortfall} onAddCredits={() => openAddCredits(TRIAL_SHORTFALL_CREDITS_REQUEST)} />
          )}

          <ul className="divide-y">
            {rows.map((row, index) => (
              <li key={row.placementId} className="flex items-center gap-4 py-4 first:pt-0">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs text-muted-foreground">{index + 1}</span>
                <div className="min-w-0 flex-1">
                  <p className="font-mono text-xs uppercase tracking-wide text-muted-foreground">Placement</p>
                  <p className="truncate text-sm">{row.region ? `${row.placementName} · ${row.region}` : row.placementName}</p>
                </div>
                <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="font-mono text-xs uppercase tracking-wide text-muted-foreground">Provider</p>
                  <p className="truncate text-sm">{row.providerName}</p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="font-mono text-xs uppercase tracking-wide text-muted-foreground">Price</p>
                  {row.price ? (
                    <d.PricePerTimeUnit
                      denom={row.price.denom}
                      perBlockValue={udenomToDenom(row.price.amount, PRICE_DISPLAY_PRECISION)}
                      showAsHourly={showAsHourly}
                      abbreviated
                    />
                  ) : (
                    <span>—</span>
                  )}
                </div>
              </li>
            ))}
          </ul>

          <div className="flex items-center justify-between rounded-lg border bg-muted p-4">
            <div>
              <p className="font-mono text-xs uppercase tracking-wide text-muted-foreground">Total deployment cost</p>
              <p className="text-xs text-muted-foreground">
                {pricedCount} of {totalCount} {totalCount === 1 ? "placement" : "placements"} priced
              </p>
            </div>
            <TotalPrice rows={rows} showAsHourly={showAsHourly} PricePerTimeUnit={d.PricePerTimeUnit} />
          </div>

          {reservation &&
            (isOnReservedProvider ? (
              <ReservationPaymentNote hardware={describeHardware(reservation)} isIncluded={isIncludedInReservation} />
            ) : (
              <OffReservationNote hardware={describeHardware(reservation)} />
            ))}

          {!isIncludedInReservation && (
            <d.FundingImpactReviewSection impact={fundingImpact} runtimeLimitHours={effectiveRuntimeLimitHours} trialGpu={trialGpu} />
          )}

          {isRuntimeLimitOffered && (
            <d.RuntimeLimitReviewSection
              isLimited={isRuntimeLimitOn}
              onLimitedChange={setIsRuntimeLimitOn}
              value={effectiveRuntimeLimitHours}
              onChange={onRuntimeLimitHoursChange}
              rows={rows}
            />
          )}
        </DialogV2Body>

        {isDeployTakingLong ? (
          <TakingLongFooter continuesWithoutPage={continuesWithoutPage} onRetryDeploy={onRetryDeploy} onBackToBids={onBackToBids} />
        ) : (
          <DialogV2Footer>
            <Button variant="ghost" onClick={goBack} disabled={updateSetting.isPending || isDeploying}>
              Back to marketplace
            </Button>
            {isDeploying ? (
              <Button className="gap-2" disabled>
                Deploying…
                <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
              </Button>
            ) : needsCreditsForGpu ? (
              <Button onClick={() => openAddCredits({ ...GPU_CREDITS_REQUEST, trialGpu })}>Add credits to deploy</Button>
            ) : (
              <Button onClick={confirmAndDeploy} className="gap-2" disabled={!canConfirm || updateSetting.isPending}>
                Confirm and deploy
                {updateSetting.isPending || isStoredRuntimeLimitLoading ? <Spinner size="small" /> : <Rocket className="h-4 w-4" />}
              </Button>
            )}
          </DialogV2Footer>
        )}
      </DialogV2Content>
    </DialogV2>
  );
};

const HOURS_PER_DAY = 24;

const GPU_CREDITS_REQUEST: AddCreditsRequest = {
  initialTab: "purchase",
  description: "GPUs aren't included in your free trial. Add credits to deploy on the GPU you picked, along with longer runtimes and the full Console.",
  context: "review_trial_gpu_locked",
  suggestFirstDeployment: false
};

const TRIAL_SHORTFALL_CREDITS_REQUEST: AddCreditsRequest = {
  initialTab: "purchase",
  description: "Add credits to keep this deployment running for longer than your trial credit allows.",
  context: "review_trial_credit_short",
  suggestFirstDeployment: false
};

function TrialShortfallNotice({ shortfall, onAddCredits }: { shortfall: TrialShortfall; onAddCredits: () => void }) {
  return (
    <div role="status" className="flex items-start gap-3 rounded-lg border border-destructive/50 bg-destructive/5 p-4">
      <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
      <div className="flex-1 space-y-1">
        <p className="text-sm font-medium">{formatUsd(shortfall.overUsd)} more than your trial credit covers</p>
        <p className="text-sm text-muted-foreground">
          Running this for {formatWholeHours(shortfall.neededHours)} takes about {formatUsd(shortfall.requiredUsd)} and your trial credit covers{" "}
          {formatUsd(shortfall.coveredUsd)}. You can still deploy it now, and it runs for {formatWholeHours(shortfall.coveredHours)} before it stops.
        </p>
      </div>
      <Button variant="outline" size="sm" onClick={onAddCredits}>
        Add credits
      </Button>
    </div>
  );
}

/** Deploying draws on the reservation only once its billing is live; until then the deposit and the price above are what this deploy pays. */
function ReservationPaymentNote({ hardware, isIncluded }: { hardware: string; isIncluded: boolean }) {
  return (
    <div role="note" className="flex flex-col gap-1 rounded-lg border p-4">
      <p className="flex items-center gap-2 text-sm font-medium">
        On your {hardware} reservation
        {!isIncluded && <Badge variant="outline">Preview data</Badge>}
      </p>
      <p className="text-xs text-muted-foreground">
        {isIncluded
          ? "Included in your reservation, no deposit: your reservation's monthly fee covers this deploy."
          : "This deploy isn't billed to your reservation, so it takes a deposit and pays the price above."}
      </p>
    </div>
  );
}

/** A provider other than the reservation's was picked, so nothing about this deploy involves the reservation. */
function OffReservationNote({ hardware }: { hardware: string }) {
  return (
    <div role="note" className="flex flex-col gap-1 rounded-lg border p-4">
      <p className="text-sm font-medium">Not on your {hardware} reservation</p>
      <p className="text-xs text-muted-foreground">
        The provider you picked isn&apos;t your reservation&apos;s, so this deploy runs on the open market and pays the price above.
      </p>
    </div>
  );
}

/** Rounds down, so a deployment is never promised more time than its credit buys. */
function formatWholeHours(hours: number): string {
  if (hours < 1) return "less than an hour";
  const wholeHours = Math.floor(hours);
  return wholeHours === 1 ? "1 hour" : `about ${wholeHours} hours`;
}

function GpuNeedsCreditsNotice() {
  return (
    <div role="status" className="flex items-start gap-3 rounded-lg border p-4">
      <LockIcon className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="space-y-1">
        <p className="text-sm font-medium">GPUs aren&apos;t included in your free trial</p>
        <p className="text-sm text-muted-foreground">The provider you picked can run your GPU now. Add credits to deploy on it, then confirm here.</p>
      </div>
    </div>
  );
}

function CoverageNotice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-3 rounded-lg border border-success/40 bg-success/5 p-4">
      <CircleCheck className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" />
      <div className="space-y-1">
        <p className="text-sm font-medium">{title}</p>
        <p className="text-sm text-muted-foreground">{children}</p>
      </div>
    </div>
  );
}

function TakingLongFooter({
  continuesWithoutPage,
  onRetryDeploy,
  onBackToBids
}: {
  continuesWithoutPage: boolean;
  onRetryDeploy: () => void;
  onBackToBids: () => void;
}) {
  return (
    <DialogV2Footer className="sm:justify-between">
      <p role="status" className="self-center text-sm text-muted-foreground">
        {continuesWithoutPage ? (
          <>
            Still deploying. It keeps going if you leave this page, and you can follow it in{" "}
            <Link href={UrlService.deploymentList()} className="underline">
              Deployments
            </Link>
            .
          </>
        ) : (
          "Still deploying. Keep this page open until it finishes."
        )}
      </p>
      <div className="flex flex-col-reverse gap-2 sm:flex-row">
        <Button variant="ghost" onClick={onBackToBids}>
          Back to bids
        </Button>
        <Button onClick={onRetryDeploy}>Retry</Button>
      </div>
    </DialogV2Footer>
  );
}

/**
 * Sums the selected offers' per-block prices and renders the USD total through the shared price component,
 * hourly for GPU deployments and monthly for CPU-only ones to match the per-placement rows. Assumes a single
 * denom across placements (one deployment shares a deposit denom), so it labels the sum with the first priced
 * row's denom; mixed denoms are not expected in this flow.
 */
function TotalPrice({
  rows,
  showAsHourly,
  PricePerTimeUnit: Price
}: {
  rows: ReviewRow[];
  showAsHourly: boolean;
  PricePerTimeUnit: FC<ComponentProps<typeof PricePerTimeUnit>>;
}) {
  const priced = rows.filter((r): r is ReviewRow & { price: { amount: string; denom: string } } => !!r.price);
  if (priced.length === 0) return <span className="text-2xl font-bold">—</span>;
  const denom = priced[0].price.denom;
  const perBlockTotal = priced.reduce((sum, r) => sum + udenomToDenom(r.price.amount, PRICE_DISPLAY_PRECISION), 0);
  return <Price denom={denom} perBlockValue={perBlockTotal} showAsHourly={showAsHourly} abbreviated className="text-2xl font-bold" />;
}
