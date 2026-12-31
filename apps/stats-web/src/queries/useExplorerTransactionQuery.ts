import { useQuery } from "@tanstack/react-query";

import { nullWhenNotFound } from "./nullWhenNotFound";
import { QueryKeys } from "./queryKeys";

import { createExplorerApi } from "@/services/explorer-api/explorer-api.service";

/** About one block. */
const UNINDEXED_REFRESH_MS = 6_000;

/** Resolves to null for a transaction the indexer does not have, and keeps asking, since it may have been sent a moment ago. */
export function useExplorerTransaction(hash: string) {
  return useQuery({
    queryKey: QueryKeys.getExplorerTransactionKey(hash),
    queryFn: async ({ signal }) => (await nullWhenNotFound(createExplorerApi().getTransaction({ hash }, { signal })))?.data ?? null,
    refetchInterval: ({ state }) => state.data === null && UNINDEXED_REFRESH_MS
  });
}
