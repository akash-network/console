import type { FC, ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { LoaderCircleIcon } from "lucide-react";

import { useReservationDeploy } from "@src/components/reservations/ReservationDeployContext";
import { useFlag } from "@src/hooks/useFlag";
import { useIsOnboarded } from "@src/hooks/useIsOnboarded";
import { useGpuModels } from "@src/queries/useGpuQuery";
import { usePlacementOffers } from "@src/queries/usePlacementOffers";
import { hasPlacementVerificationRequirement } from "@src/queries/useScreenedProviders";
import { useDeploymentCpuArch, useDeploymentGpuCount } from "../DeploymentResourceSummary/useDeploymentResourceSummary";
import { InvalidSpecReasons } from "../InvalidSpecReasons/InvalidSpecReasons";
import type { DeploymentFlowPhase } from "../useDeploymentFlow/useDeploymentFlow";
import { BidCollecting } from "./BidCollecting/BidCollecting";
import { useFirstBidBeat } from "./BidCollecting/useFirstBidBeat";
import { MarketplaceProvidersTable } from "./MarketplaceProvidersTable/MarketplaceProvidersTable";
import { useProviderSearch } from "./MarketplaceProvidersTable/useProviderSearch/useProviderSearch";
import { ProviderSearchInput } from "./ProviderSearchInput/ProviderSearchInput";

export const DEPENDENCIES = {
  usePlacementOffers,
  useProviderSearch,
  MarketplaceProvidersTable,
  ProviderSearchInput,
  BidCollecting,
  useDeploymentGpuCount,
  useDeploymentCpuArch,
  useIsOnboarded,
  useGpuModels,
  useReservationDeploy,
  InvalidSpecReasons,
  useFlag
};

interface Props {
  sdl: string;
  placementName: string;
  regions?: readonly string[];
  phase: DeploymentFlowPhase;
  dseq: string | null;
  selectedPlacementId: string;
  selectedBidId?: string;
  recommendedBidIds?: string[];
  /** The bid picked by the cheapest responding provider rule, which the pane spells out while that bid is open. */
  cheapestRecommendedBidId?: string;
  onSelectProvider: (placementId: string, bidId: string) => void;
  /** `expanded` is the full-width picker of the two panel layout: rows select their offer, the placement chips name the placement and a globe stands in for the table until the first bid. */
  variant?: "pane" | "expanded";
  chips?: ReactNode;
  /** Replaces the waiting card, for a deployment whose wait for a first bid ran out. */
  notice?: ReactNode;
  dependencies?: typeof DEPENDENCIES;
}

/** A pick lands on the next placement once the previous pick advanced to it, so a double click must not choose there too. */
const MIN_PICK_DELAY_AFTER_PLACEMENT_CHANGE_MS = 400;

const AWAITING_BIDS_COPY: Partial<Record<DeploymentFlowPhase, { title: string; description: string }>> = {
  creating: { title: "Creating your deployment", description: "Providers start bidding as soon as your deployment is created." },
  quoting: {
    title: "Waiting for bids",
    description: "The providers below can host this placement and are sending their bids. You can pick one as soon as its bid arrives."
  }
};

export const MarketplacePane: FC<Props> = ({
  sdl,
  placementName,
  regions,
  phase,
  dseq,
  selectedPlacementId,
  selectedBidId,
  recommendedBidIds,
  cheapestRecommendedBidId,
  onSelectProvider,
  variant = "pane",
  chips,
  notice,
  dependencies: d = DEPENDENCIES
}) => {
  const isProviderVerificationEnabled = d.useFlag("provider_verification");
  const verificationRequired = useMemo(() => hasPlacementVerificationRequirement(sdl, placementName), [placementName, sdl]);
  const isExpanded = variant === "expanded";
  const { offers, exclusions, isLoading, isError, isInvalid } = d.usePlacementOffers({
    phase,
    dseq: dseq ?? undefined,
    sdl,
    placementName,
    regions,
    verificationEnabled: isProviderVerificationEnabled
  });
  const { query, setQuery, clear, filteredProviders, isSearchActive } = d.useProviderSearch(offers);
  const hasFailedWithoutData = isError && offers.length === 0;
  const isAwaitingFirstBid = offers.length > 0 && offers.every(offer => offer.offerState === "searching");
  const awaitingBids = isAwaitingFirstBid && !notice ? AWAITING_BIDS_COPY[phase] : undefined;
  const isCollectingBids = isExpanded && !!awaitingBids;
  const firstBidder = useFirstBidBeat({ isWaiting: isCollectingBids, placementId: selectedPlacementId, offers });
  const gpuCount = d.useDeploymentGpuCount(selectedPlacementId);
  const requestedCpuArch = d.useDeploymentCpuArch(selectedPlacementId);
  /** Provider names link out only once the user is onboarded: the route gate bounces a not-yet-onboarded user back into the funnel, so the link would dead-end. */
  const showProviderLink = d.useIsOnboarded();
  const { data: gpuVendors } = d.useGpuModels();
  const reservedProviderAddress = d.useReservationDeploy()?.reservation.providerAddress;
  const showsRecommendationRule = !!cheapestRecommendedBidId && offers.some(offer => offer.bidId === cheapestRecommendedBidId);
  const placementShownAt = useRef(Date.now());

  useEffect(
    function startOverOnAnotherPlacement() {
      placementShownAt.current = Date.now();
      if (isExpanded) clear();
    },
    [selectedPlacementId, isExpanded, clear]
  );

  const selectProvider = useCallback(
    (bidId: string) => {
      if (isExpanded && Date.now() - placementShownAt.current < MIN_PICK_DELAY_AFTER_PLACEMENT_CHANGE_MS) return;
      onSelectProvider(selectedPlacementId, bidId);
    },
    [isExpanded, onSelectProvider, selectedPlacementId]
  );

  return (
    <section aria-labelledby="configure-marketplace-pane-heading" className="flex flex-col lg:h-full lg:min-h-0">
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-4 border-b border-zinc-300 px-4 dark:border-zinc-700">
        <div className="flex min-w-0 items-center">
          <h2
            id="configure-marketplace-pane-heading"
            tabIndex={-1}
            className="shrink-0 font-mono text-sm font-medium uppercase text-muted-foreground outline-none"
          >
            {isExpanded ? "Compute Marketplace" : "3. Compute Marketplace"}
          </h2>
          {!isExpanded && <span className="ml-2 min-w-0 truncate font-mono text-sm font-semibold text-blue-500">• {placementName}</span>}
        </div>
        <d.ProviderSearchInput value={query} onChange={setQuery} onClear={clear} />
      </header>
      {chips}
      <div className="flex flex-col p-4 lg:flex-1 lg:overflow-y-auto">
        {hasFailedWithoutData ? (
          <p role="alert" className="text-sm text-muted-foreground">
            Failed to load providers. Please try again.
          </p>
        ) : isInvalid ? (
          <div role="status" className="flex flex-col items-start gap-1">
            <p className="text-sm font-medium">No providers to show yet</p>
            <d.InvalidSpecReasons />
          </div>
        ) : isCollectingBids || firstBidder ? (
          <d.BidCollecting phase={phase} providers={offers} placementName={placementName} bidder={firstBidder} />
        ) : (
          <div className="flex flex-col gap-4 duration-300 animate-in fade-in motion-reduce:animate-none">
            {notice}
            {awaitingBids && !isExpanded && (
              <div role="status" className="flex items-start gap-3 rounded-lg border border-zinc-300 bg-muted/40 p-4 dark:border-zinc-700">
                <LoaderCircleIcon className="mt-0.5 h-5 w-5 shrink-0 animate-spin text-primary" aria-hidden="true" />
                <div className="flex flex-col gap-1">
                  <p className="text-sm font-semibold">{awaitingBids.title}</p>
                  <p className="text-sm text-muted-foreground">{awaitingBids.description}</p>
                </div>
              </div>
            )}
            {showsRecommendationRule && (
              <p className="text-sm text-muted-foreground">
                {reservedProviderAddress
                  ? "Recommended: the provider in your reservation. Any other provider you pick deploys on the open market."
                  : "Recommended: the cheapest of the first bids from a provider that is responding. You can pick any other."}
              </p>
            )}
            <d.MarketplaceProvidersTable
              providers={filteredProviders}
              exclusions={exclusions}
              verificationEnabled={isProviderVerificationEnabled}
              verificationRequired={isProviderVerificationEnabled && verificationRequired}
              isBusy={!!awaitingBids}
              isLoading={isLoading}
              isSearchActive={isSearchActive}
              onClearSearch={clear}
              selectedBidId={selectedBidId}
              recommendedBidIds={recommendedBidIds}
              reservedProviderAddress={reservedProviderAddress}
              onSelect={selectProvider}
              isSelectable={phase === "quoting"}
              gpuCount={gpuCount}
              showProviderLink={showProviderLink}
              gpuVendors={gpuVendors}
              emptyMessage={requestedCpuArch ? `No ${requestedCpuArch} providers matched this configuration.` : undefined}
              selectOnRowClick={isExpanded}
            />
          </div>
        )}
      </div>
    </section>
  );
};
