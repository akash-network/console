import { providerDisplayName } from "@src/utils/providerUtils";
import { useMemo } from "react";

import { deriveProviderUptime } from "@src/components/deployments/ConfigureDeployment/MarketplacePane/MarketplaceProvidersTable/ProviderUptimeCell/deriveProviderUptime";
import { BID_POLL_INTERVAL, useListBids } from "@src/queries/useListBids";
import { useProvidersByAddresses } from "@src/queries/useProvidersQuery";
import type { ProviderVerificationExclusion, ScreenedProvider } from "@src/queries/useScreenedProviders";
import { useScreenedProviders } from "@src/queries/useScreenedProviders";
import { formatBidId } from "@src/utils/bids/bidId";
import { getGpusFromAttributes } from "@src/utils/deploymentUtils";
import { getPlacementGseq } from "@src/utils/sdl/placementGseq";
import { isInPickedRegions } from "@src/utils/sdl/placementRegions";

export type OfferState = "searching" | "submitted" | "closed" | "unavailable";

export type OfferedGpu = ReturnType<typeof getGpusFromAttributes>[number];

/** A screened provider annotated with its on-chain bid status. Extends ScreenedProvider so the marketplace table keeps its existing columns/uptime/sorting. */
export interface PlacementOffer extends ScreenedProvider {
  offerState: OfferState;
  bidId?: string;
  price?: { amount: string; denom: string };
  /** The GPU models the provider bid with, which names the concrete model when the spec accepts any. */
  gpus?: OfferedGpu[];
}

/** One deployment bid from listBids, derived from the query result so it can't drift from the SDK's bid shape (matches the sibling quote hooks). */
type BidEntry = NonNullable<ReturnType<typeof useListBids>["data"]>["data"][number];

type BidderProvider = { hostUri: string; isAudited: boolean; organization: string | null; locationRegion: string | null };

interface UsePlacementOffersInput {
  phase: "configuring" | "creating" | "quoting" | "deploying" | "error";
  dseq?: string;
  sdl: string;
  placementName: string;
  regions?: readonly string[];
  verificationEnabled?: boolean;
}

interface UsePlacementOffersResult {
  offers: PlacementOffer[];
  exclusions: ProviderVerificationExclusion[];
  isLoading: boolean;
  isError: boolean;
  /** True while still configuring a spec that can't be screened — the marketplace shows a message instead of a list. */
  isInvalid: boolean;
}

// eslint-disable-next-line akash/dependencies-component-or-hook
export const DEPENDENCIES = { useScreenedProviders, useListBids, useProvidersByAddresses, getPlacementGseq };

/**
 * The shared offers seam, read by the marketplace pane so screening and bids can never disagree about which
 * offers exist.
 *
 * - While screening (`configuring`/`creating`) it returns the screened providers as `searching` offers.
 * - Otherwise, until this placement's first bid arrives, it keeps showing the screened candidates as
 *   `searching`, so the marketplace is never blank while bids are still coming in.
 * - Once bids exist it returns a 1:1 merge of the screened pool with the bids, deduplicated by provider
 *   address: an open bid is `submitted` (priced, selectable), a closed bid is `closed`, and a screened
 *   provider that never bid is `unavailable`. A provider that bid without being screened is still included.
 *   Screened metadata (name, region, audited flag, incident-derived uptime) is reused for any provider that
 *   was screened; only a bidder that was never screened is looked up by address, as its bid arrives.
 *
 * Once the deployment is locked (`creating`/`quoting`/`deploying`) screening is paused and the last
 * screened set is kept (`keepPreviousData`) as both the pre-bid fallback and the metadata source. A spec this
 * page never screened, such as a deployment the assistant created, is still screened once. `listBids`
 * returns every bid for the deployment across its groups, so bids are scoped to this placement by its group
 * sequence (`gseq`). Several picked regions can't be enforced on chain, so the screened pool already holds only
 * providers located in them and a bid counts only once its provider is known to be located in one of them.
 */
export function usePlacementOffers(
  { phase, dseq, sdl, placementName, regions, verificationEnabled = false }: UsePlacementOffersInput,
  dependencies: typeof DEPENDENCIES = DEPENDENCIES
): UsePlacementOffersResult {
  const isLocked = phase === "creating" || phase === "quoting" || phase === "deploying";
  const isScreening = phase === "configuring" || phase === "creating";
  const screened = dependencies.useScreenedProviders({ sdl, placementName, regions, enabled: isLocked ? "until-screened" : true });
  const bidsQuery = dependencies.useListBids(dseq, { enabled: phase === "quoting", refetchInterval: BID_POLL_INTERVAL });
  const gseq = useMemo(() => dependencies.getPlacementGseq(sdl, placementName), [dependencies, sdl, placementName]);
  const screenedByOwner = useMemo(() => new Map(screened.providers.map(provider => [provider.owner, provider])), [screened.providers]);
  const groupBids = useMemo(() => (bidsQuery.data?.data ?? []).filter(entry => gseq === undefined || entry.bid.id.gseq === gseq), [bidsQuery.data, gseq]);
  const unscreenedBidderAddresses = useMemo(
    () => groupBids.map(entry => entry.bid.id.provider).filter(owner => !screenedByOwner.has(owner)),
    [groupBids, screenedByOwner]
  );
  const unscreenedBidders = dependencies.useProvidersByAddresses(unscreenedBidderAddresses, { enabled: !isScreening });
  const providersByOwner = useMemo(() => new Map(unscreenedBidders.data.map(provider => [provider.owner, provider])), [unscreenedBidders.data]);
  const placementBids = useMemo(
    () =>
      groupBids.filter(entry => {
        const owner = entry.bid.id.provider;
        return screenedByOwner.has(owner) || isInPickedRegions(regions, providersByOwner.get(owner)?.locationRegion);
      }),
    [groupBids, screenedByOwner, providersByOwner, regions]
  );
  const exclusions = screened.exclusions ?? [];
  const hasVerificationScreening = verificationEnabled && (exclusions.length > 0 || screened.providers.some(hasVerificationResult));
  const biddingOwners = useMemo(() => new Set(placementBids.map(entry => entry.bid.id.provider)), [placementBids]);

  const hasBidOffers = !isScreening && placementBids.length > 0;
  const offers = useMemo(
    function buildOffers(): PlacementOffer[] {
      if (!hasBidOffers) return rankOffers(screened.providers.map(toSearchingOffer), hasVerificationScreening);

      const bidByOwner = pickBestBidPerOwner(placementBids);
      const merged = mergedOwners(screened.providers, bidByOwner).map(function toMergedOffer(owner): PlacementOffer {
        const meta = screenedByOwner.get(owner) ?? providerListToOffer(owner, providersByOwner.get(owner));
        const entry = bidByOwner.get(owner);
        if (entry?.bid.state === "open")
          return { ...meta, offerState: "submitted", bidId: formatBidId(entry.bid.id), price: entry.bid.price, gpus: getOfferedGpus(entry) };
        if (entry) return { ...meta, offerState: "closed", bidId: undefined, price: entry.bid.price, gpus: getOfferedGpus(entry) };
        return { ...meta, offerState: "unavailable", bidId: undefined, price: undefined, gpus: undefined };
      });
      return rankOffers(merged, hasVerificationScreening);
    },
    [hasBidOffers, screened.providers, screenedByOwner, placementBids, providersByOwner, hasVerificationScreening]
  );

  const isQuoting = phase === "quoting";
  return {
    offers,
    exclusions: verificationEnabled ? exclusions.filter(exclusion => !biddingOwners.has(exclusion.owner)) : [],
    isLoading: (screened.isLoading && !hasBidOffers) || (isQuoting && offers.length === 0 && bidsQuery.isLoading),
    isError: screened.isError || (isQuoting && bidsQuery.isError),
    isInvalid: !isLocked && screened.isInvalid
  };
}

/** A screened provider as a not-yet-bid offer — shown while screening and before this placement's first bid. */
function toSearchingOffer(provider: ScreenedProvider): PlacementOffer {
  return { ...provider, offerState: "searching", bidId: undefined, price: undefined, gpus: undefined };
}

function getOfferedGpus(entry: BidEntry): OfferedGpu[] {
  const gpus = entry.bid.resources_offer.flatMap(offer => getGpusFromAttributes(offer.resources.gpu.attributes)).filter(isNamedGpu);
  return [...new Map(gpus.map(gpu => [`${gpu.vendor}/${gpu.model}`, gpu])).values()];
}

/** Bid attributes are provider-written, so a key may lack a model segment or carry a wildcard. */
function isNamedGpu(gpu: OfferedGpu): boolean {
  return !!gpu.model && gpu.model !== "*";
}

/** The best bid per provider address: an open bid always wins over a closed one so a re-bidding provider stays selectable. */
function pickBestBidPerOwner(entries: BidEntry[]): Map<string, BidEntry> {
  const byOwner = new Map<string, BidEntry>();
  for (const entry of entries) {
    const existing = byOwner.get(entry.bid.id.provider);
    if (!existing || (existing.bid.state !== "open" && entry.bid.state === "open")) byOwner.set(entry.bid.id.provider, entry);
  }
  return byOwner;
}

/** Screened owners first (deduped by address, first-seen order), then any bidder that was never screened, so the merge is a 1:1 superset of the screened pool with no repeated rows. */
function mergedOwners(screened: ScreenedProvider[], bidByOwner: Map<string, BidEntry>): string[] {
  const owners: string[] = [];
  const seen = new Set<string>();
  for (const provider of screened) {
    if (!seen.has(provider.owner)) {
      owners.push(provider.owner);
      seen.add(provider.owner);
    }
  }
  for (const owner of bidByOwner.keys()) {
    if (!seen.has(owner)) {
      owners.push(owner);
      seen.add(owner);
    }
  }
  return owners;
}

function rankOffers(offers: PlacementOffer[], enabled: boolean): PlacementOffer[] {
  if (!enabled) return offers;

  const now = Date.now();
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const uptimeByOwner = new Map(offers.map(offer => [offer.owner, deriveProviderUptime(offer.incidents ?? [], now, timeZone).percent]));

  return [...offers].sort((left, right) => {
    const leftSummary = left.verification?.summary;
    const rightSummary = right.verification?.summary;
    const byTier = (rightSummary?.tierGateTier ?? -1) - (leftSummary?.tierGateTier ?? -1);
    if (byTier !== 0) return byTier;

    const byAuditors = (rightSummary?.validAuditors.length ?? -1) - (leftSummary?.validAuditors.length ?? -1);
    if (byAuditors !== 0) return byAuditors;

    const byUptime = (uptimeByOwner.get(right.owner) ?? 0) - (uptimeByOwner.get(left.owner) ?? 0);
    if (byUptime !== 0) return byUptime;

    const byPrice = comparePrice(left.price, right.price);
    if (byPrice !== 0) return byPrice;

    return providerDisplayName(left).localeCompare(providerDisplayName(right));
  });
}

function hasVerificationResult(provider: ScreenedProvider): boolean {
  return provider.verification?.outcome === "pass" || provider.verification?.outcome === "not_evaluated";
}

function comparePrice(left: PlacementOffer["price"], right: PlacementOffer["price"]): number {
  if (!left && !right) return 0;
  if (!left) return 1;
  if (!right) return -1;
  if (left.denom !== right.denom) return left.denom.localeCompare(right.denom);

  const leftAmount = BigInt(left.amount);
  const rightAmount = BigInt(right.amount);
  return leftAmount < rightAmount ? -1 : leftAmount > rightAmount ? 1 : 0;
}

/**
 * A screened-provider-shaped record for a bidder that was never screened, so the table renders it identically.
 * The provider record (once looked up) supplies the name (organization, else host), region and audited flag; uptime
 * is left to the table's neutral fallback since the provider record carries no per-day incident history.
 */
function providerListToOffer(owner: string, provider?: BidderProvider): ScreenedProvider {
  return {
    owner,
    hostUri: provider?.hostUri ?? "",
    isAudited: provider?.isAudited ?? false,
    createdAt: "",
    location: provider?.locationRegion || null,
    organization: provider?.organization || null,
    availableGpus: 0,
    incidents: []
  };
}
