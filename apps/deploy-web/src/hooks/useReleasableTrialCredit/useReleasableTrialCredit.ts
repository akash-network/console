"use client";
import { useWallet } from "@src/context/WalletProvider";
import { usePricing } from "@src/hooks/usePricing/usePricing";
import { useBalances } from "@src/queries/useBalancesQuery";
import { type Activity, useActivityFeedQuery } from "@src/queries/useLatestActivitiesQuery";
import { useAllLeases } from "@src/queries/useLeaseQuery";
import { LIVE_LEASE_STATES } from "@src/utils/leaseUtils";

export const DEPENDENCIES = { useWallet, usePricing, useBalances, useAllLeases, useActivityFeedQuery };

/** Must match what the api closes before a trial's create: open deployments with no live lease and none on its way. Undefined until known. */
export function useReleasableTrialCredit({ enabled, dependencies: d = DEPENDENCIES }: { enabled: boolean; dependencies?: typeof DEPENDENCIES }) {
  const { address } = d.useWallet();
  const { udenomToUsd } = d.usePricing();
  const { data: balances } = d.useBalances(address, { enabled });
  const { data: liveLeases } = d.useAllLeases(address, { state: LIVE_LEASE_STATES, enabled });
  const { data: feed } = d.useActivityFeedQuery({ enabled });

  if (!balances || !liveLeases || !feed) return undefined;

  const keptDseqs = new Set([...liveLeases.map(lease => lease.dseq), ...feed.activities.filter(isLeaseOnItsWay).map(activity => activity.meta.dseq)]);

  return balances.activeDeployments
    .filter(({ dseq }) => !keptDseqs.has(dseq))
    .flatMap(({ escrow }) => escrow.funds)
    .reduce((totalUsd, { amount, denom }) => totalUsd + udenomToUsd(amount, denom), 0);
}

function isLeaseOnItsWay({ type, status }: Activity): boolean {
  return type === "lease_create" && status === "pending";
}
