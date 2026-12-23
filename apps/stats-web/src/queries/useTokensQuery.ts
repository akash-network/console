import { useQuery } from "@tanstack/react-query";

import { nullWhenNotFound } from "./nullWhenNotFound";
import { QueryKeys } from "./queryKeys";

import { BUILT_IN_UNITS, toTokenUnits } from "@/lib/coins/coins";
import { createExplorerApi } from "@/services/explorer-api/explorer-api.service";

const TOKENS_FRESH_MS = 10 * 60 * 1000;
const MAX_HOLDERS = 100;

/** Resolves to null until the indexer has read the supply. */
export function useTokens() {
  return useQuery({
    queryKey: QueryKeys.getTokensKey(),
    queryFn: async ({ signal }) => {
      const response = await nullWhenNotFound(createExplorerApi().listTokens({}, { signal }));
      return response && { ...response.data, units: toTokenUnits(response.data.tokens) };
    },
    staleTime: TOKENS_FRESH_MS
  });
}

/** One list for every amount on a page. Only the built-in tokens have a name while the list is missing. */
export function useTokenUnits() {
  return useTokens().data?.units ?? BUILT_IN_UNITS;
}

export function useTokenHolders(denom: string) {
  return useQuery({
    queryKey: QueryKeys.getTokenHoldersKey(denom),
    queryFn: async ({ signal }) => (await createExplorerApi().listTokenHolders({ denom, limit: MAX_HOLDERS }, { signal })).data
  });
}
