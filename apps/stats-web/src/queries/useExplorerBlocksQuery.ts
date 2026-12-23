import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { nullWhenNotFound } from "./nullWhenNotFound";
import { QueryKeys } from "./queryKeys";

import { BLOCKS_PER_PAGE } from "@/lib/blockPages/blockPages";
import { createExplorerApi } from "@/services/explorer-api/explorer-api.service";

/** About one block. */
const LIVE_REFRESH_MS = 6_000;
const STATS_REFRESH_MS = 30_000;

export function useExplorerBlocks({ before, isLive }: { before: number | undefined; isLive: boolean }) {
  return useQuery({
    queryKey: QueryKeys.getExplorerBlocksKey(before),
    queryFn: async ({ signal }) => (await createExplorerApi().listBlocks({ before, limit: BLOCKS_PER_PAGE }, { signal })).data,
    placeholderData: keepPreviousData,
    refetchInterval: isLive && LIVE_REFRESH_MS,
    refetchOnWindowFocus: isLive
  });
}

export function useBlockStats() {
  return useQuery({
    queryKey: QueryKeys.getBlockStatsKey(),
    queryFn: async ({ signal }) => (await createExplorerApi().getBlockStats({}, { signal })).data,
    refetchInterval: STATS_REFRESH_MS
  });
}

/** Resolves to null for a height the indexer does not have. */
export function useExplorerBlock(height: number) {
  return useQuery({
    queryKey: QueryKeys.getExplorerBlockKey(height),
    queryFn: async ({ signal }) => (await nullWhenNotFound(createExplorerApi().getBlock({ height }, { signal })))?.data ?? null
  });
}

/** Asks again while the block is the newest one, since its signatures arrive with the block after it. */
export function useBlockSignatures(height: number) {
  return useQuery({
    queryKey: QueryKeys.getBlockSignaturesKey(height),
    queryFn: async ({ signal }) => (await createExplorerApi().getBlockSignatures({ height }, { signal })).data,
    refetchInterval: ({ state }) => state.data?.status === "pending" && LIVE_REFRESH_MS
  });
}
