import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";

import { nullWhenNotFound } from "./nullWhenNotFound";
import { QueryKeys } from "./queryKeys";

import type { TransferFilters } from "@/lib/chainRoutes/chainRoutes";
import { createExplorerApi } from "@/services/explorer-api/explorer-api.service";

const TRANSFERS_PER_PAGE = 25;
const MAX_RELAYERS = 100;

/** Resolves to null until the indexer has read the channels. */
export function useChainRoutes() {
  return useQuery({
    queryKey: QueryKeys.getChainRoutesKey(),
    queryFn: async ({ signal }) => {
      const response = await nullWhenNotFound(createExplorerApi().listIbcChannels({}, { signal }));
      return response && response.data;
    }
  });
}

export function useChainTransfers(filters: TransferFilters & { channel?: number }) {
  return useInfiniteQuery({
    queryKey: QueryKeys.getChainTransfersKey(filters),
    queryFn: ({ signal, pageParam: before }) => createExplorerApi().listIbcTransfers({ ...filters, before, limit: TRANSFERS_PER_PAGE }, { signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor ?? undefined
  });
}

export function useChainTransferDays(query: { channel?: number; days: number }) {
  return useQuery({
    queryKey: QueryKeys.getChainTransferDaysKey(query),
    queryFn: async ({ signal }) => (await createExplorerApi().listIbcTransferDays(query, { signal })).data,
    placeholderData: keepPreviousData
  });
}

export function useRelayers(query: { channel?: number; days: number }) {
  return useQuery({
    queryKey: QueryKeys.getRelayersKey(query),
    queryFn: async ({ signal }) => (await createExplorerApi().listIbcRelayers({ ...query, limit: MAX_RELAYERS }, { signal })).data,
    placeholderData: keepPreviousData
  });
}
