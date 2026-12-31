import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";

import { QueryKeys } from "./queryKeys";

import type { ActivityFilters } from "@/lib/addressActivity/addressActivity";
import { toActivityQuery } from "@/lib/addressActivity/addressActivity";
import { createExplorerApi } from "@/services/explorer-api/explorer-api.service";

const ACTIVITY_ROWS_PER_PAGE = 25;

/** Every few blocks, so rewards keep growing on the page. */
const REFRESH_MS = 30_000;

export function useAddressBalanceDays(address: string, denom: string, days: number) {
  return useQuery({
    queryKey: QueryKeys.getAddressBalanceDaysKey(address, denom, days),
    queryFn: async ({ signal }) => (await createExplorerApi().listAddressBalanceDays({ address, denom, days }, { signal })).data,
    placeholderData: keepPreviousData
  });
}

export function useAddressActivity(address: string, filters: ActivityFilters) {
  const query = toActivityQuery(filters);

  return useInfiniteQuery({
    queryKey: QueryKeys.getAddressActivityKey(address, query),
    queryFn: async ({ signal, pageParam: before }) =>
      (await createExplorerApi().listAddressBalanceHistory({ address, ...query, before, limit: ACTIVITY_ROWS_PER_PAGE }, { signal })).data,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor ?? undefined
  });
}

export function useAddressMarketplaceTotals(address: string) {
  return useQuery({
    queryKey: QueryKeys.getAddressMarketplaceTotalsKey(address),
    queryFn: async ({ signal }) => (await createExplorerApi().listAddressMarketplaceTotals({ address }, { signal })).data
  });
}

export function useAddressProposalVotes(address: string) {
  return useQuery({
    queryKey: QueryKeys.getAddressProposalVotesKey(address),
    queryFn: async ({ signal }) => (await createExplorerApi().listAddressProposalVotes({ address }, { signal })).data
  });
}

export function useAddressHoldings(address: string) {
  return useQuery({
    queryKey: QueryKeys.getAddressHoldingsKey(address),
    queryFn: async ({ signal }) => (await createExplorerApi().listAddressHoldings({ address }, { signal })).data,
    refetchInterval: REFRESH_MS
  });
}
