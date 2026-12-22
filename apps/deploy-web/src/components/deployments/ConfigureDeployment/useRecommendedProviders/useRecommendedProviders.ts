import { useCallback, useEffect, useRef, useState } from "react";

import { BID_POLL_INTERVAL } from "@src/queries/useListBids";
import { useFirstReachableProvider, useProvidersByAddresses } from "@src/queries/useProvidersQuery";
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
  useFirstReachableProvider,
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
 */
export function useRecommendedProviders({ flow, sdl, placements, isPaused }: Input, dependencies: typeof DEPENDENCIES = DEPENDENCIES) {
  const { dseq, selections } = flow;
  const { recommendProvider } = flow.actions;
  const userPicks = useRef(new Set<string>());
  const [settledDseq, setSettledDseq] = useState<string | null>(null);

  const isRecommending = flow.phase === "quoting" && !flow.deployError && !isPaused;
  const openBids = isRecommending ? flow.bids.filter(({ bid }) => bid.state === "open") : [];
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
  const target = firstPlacementWithCandidates(unpickedPlacements, openBids, bidders.data, placement => dependencies.getPlacementGseq(sdl, placement.name));

  const isReadyToProbe = !!target && settledDseq === dseq && !bidders.isLoading;
  const { data: reachableProvider } = dependencies.useFirstReachableProvider(target ? `${dseq}/${target.gseq}/recommended` : null, target?.candidates, {
    enabled: isReadyToProbe,
    refetchInterval: BID_POLL_INTERVAL,
    preferListOrder: true
  });
  const recommendedBid = isReadyToProbe ? target.bids.find(({ bid }) => bid.id.provider === reachableProvider?.owner) : undefined;
  const recommendedBidId = recommendedBid && formatBidId(recommendedBid.bid.id);
  const targetPlacementId = target?.placementId;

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

/** The first placement holding an open bid from a provider it may use, with those providers cheapest first. */
function firstPlacementWithCandidates(
  placements: ReadonlyArray<PlacementType>,
  openBids: DeploymentFlow["bids"],
  bidders: ApiProviderList[],
  gseqOf: (placement: PlacementType) => number | undefined
) {
  for (const placement of placements) {
    const gseq = gseqOf(placement);
    const bids = openBids.filter(({ bid }) => bid.id.gseq === gseq);
    const priceOf = new Map(bids.map(({ bid }) => [bid.id.provider, Number(bid.price.amount)]));
    const candidates = bidders
      .filter(provider => priceOf.has(provider.owner) && isInPickedRegions(placement.regions, provider.locationRegion))
      .sort((a, b) => priceOf.get(a.owner)! - priceOf.get(b.owner)!);
    if (candidates.length > 0) return { placementId: placement.id, gseq, bids, candidates };
  }
  return undefined;
}
