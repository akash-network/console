import { useCallback, useEffect, useRef, useState } from "react";

import { useRequestedReservation, useReservationDeploy } from "@src/components/reservations/ReservationDeployContext";
import { BID_POLL_INTERVAL } from "@src/queries/useListBids";
import { useFirstReachableProviders, useProvidersByAddresses } from "@src/queries/useProvidersQuery";
import type { PlacementType } from "@src/types";
import type { ApiProviderList } from "@src/types/provider";
import { formatBidId } from "@src/utils/bids/bidId";
import { getPlacementGseq } from "@src/utils/sdl/placementGseq";
import { isInPickedRegions } from "@src/utils/sdl/placementRegions";
import type { DeploymentFlow } from "../useDeploymentFlow/useDeploymentFlow";

/** Providers bid a few seconds apart, so choosing on the very first bid would mostly recommend whoever answers quickest. */
export const RECOMMENDATION_SETTLE_MS = 5000;

export const DEPENDENCIES = {
  useProvidersByAddresses,
  useFirstReachableProviders,
  useReservationDeploy,
  useRequestedReservation,
  // eslint-disable-next-line akash/dependencies-component-or-hook
  getPlacementGseq
};

type Input = {
  flow: Pick<DeploymentFlow, "phase" | "dseq" | "bids" | "selections" | "deployError" | "actions">;
  sdl: string;
  placements: ReadonlyArray<PlacementType>;
  /** Holds recommendations back while the user is reading what they are about to confirm. */
  isPaused: boolean;
};

/**
 * Selects a provider for every placement that has none: the cheapest open bid whose provider answers, by the same
 * status check the one-click deploy matches with. A placement the user has picked for is never recommended again.
 * Deploying on a reservation, only the reservation's provider is recommended: when it doesn't bid, nothing is selected. While the reservation
 * the link asks for is still loading nothing is recommended, so an open-market pick can't land before it.
 */
export function useRecommendedProviders({ flow, sdl, placements, isPaused }: Input, dependencies: typeof DEPENDENCIES = DEPENDENCIES) {
  const { dseq, selections } = flow;
  const { recommendProvider } = flow.actions;
  const userPicks = useRef(new Set<string>());
  const [settledDseq, setSettledDseq] = useState<string | null>(null);

  const isReservationPending = !!dependencies.useRequestedReservation()?.isPending;
  const isRecommending = flow.phase === "quoting" && !flow.deployError && !isPaused && !isReservationPending;
  const reservedProvider = dependencies.useReservationDeploy()?.reservation.providerAddress;
  const openBids = isRecommending ? flow.bids.filter(({ bid }) => bid.state === "open" && (!reservedProvider || bid.id.provider === reservedProvider)) : [];
  const hasOpenBids = openBids.length > 0;

  useEffect(
    function waitForTheFirstBidsToComeIn() {
      if (!hasOpenBids) return;
      const timer = setTimeout(() => setSettledDseq(dseq), RECOMMENDATION_SETTLE_MS);
      return function cancelWait() {
        clearTimeout(timer);
      };
    },
    [hasOpenBids, dseq]
  );

  const bidders = dependencies.useProvidersByAddresses(
    openBids.map(({ bid }) => bid.id.provider),
    { enabled: isRecommending }
  );
  const unpickedPlacements = placements.filter(placement => !selections[placement.id] && !userPicks.current.has(`${dseq}/${placement.id}`));
  const targets = placementsWithCandidates(unpickedPlacements, openBids, bidders.data, placement => dependencies.getPlacementGseq(sdl, placement.name));

  const isReadyToProbe = settledDseq === dseq && !bidders.isLoading;
  const reachableProviders = dependencies.useFirstReachableProviders(
    targets.map(target => ({ placementKey: `${dseq}/${target.gseq}/recommended`, providers: target.candidates })),
    { enabled: isReadyToProbe, gcTime: 0, refetchInterval: BID_POLL_INTERVAL, preferListOrder: true }
  );
  const recommendation = isReadyToProbe ? firstRecommendation(targets, reachableProviders) : undefined;
  const recommendedBidId = recommendation?.bidId;
  const targetPlacementId = recommendation?.placementId;

  useEffect(
    function selectTheRecommendedProvider() {
      if (targetPlacementId && recommendedBidId) recommendProvider(targetPlacementId, recommendedBidId);
    },
    [targetPlacementId, recommendedBidId, recommendProvider]
  );

  const rememberUserPick = useCallback(
    (placementId: string) => {
      userPicks.current.add(`${dseq}/${placementId}`);
    },
    [dseq]
  );

  return { rememberUserPick };
}

/** The placements holding an open bid from a provider they may use, each with those providers cheapest first. */
function placementsWithCandidates(
  placements: ReadonlyArray<PlacementType>,
  openBids: DeploymentFlow["bids"],
  bidders: ApiProviderList[],
  gseqOf: (placement: PlacementType) => number | undefined
) {
  return placements.flatMap(placement => {
    const gseq = gseqOf(placement);
    const bids = openBids.filter(({ bid }) => bid.id.gseq === gseq);
    const priceOf = new Map(bids.map(({ bid }) => [bid.id.provider, Number(bid.price.amount)]));
    const candidates = bidders
      .filter(provider => priceOf.has(provider.owner) && isInPickedRegions(placement.regions, provider.locationRegion))
      .sort((a, b) => priceOf.get(a.owner)! - priceOf.get(b.owner)!);
    const candidateBids = bids.filter(({ bid }) => candidates.some(provider => provider.owner === bid.id.provider));
    return candidates.length > 0 ? [{ placementId: placement.id, gseq, bids: candidateBids, candidates }] : [];
  });
}

/** One at a time: selecting a placement drops it from the targets, which brings the next one forward. */
function firstRecommendation(targets: ReturnType<typeof placementsWithCandidates>, reachableProviders: Array<ApiProviderList | null | undefined>) {
  for (const [index, { placementId, bids }] of targets.entries()) {
    const recommendedBid = bids.find(({ bid }) => bid.id.provider === reachableProviders[index]?.owner);
    if (recommendedBid) return { placementId, bidId: formatBidId(recommendedBid.bid.id) };
  }
  return undefined;
}
