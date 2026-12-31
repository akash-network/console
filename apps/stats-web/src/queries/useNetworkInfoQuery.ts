import { useQuery } from "@tanstack/react-query";

import { nullWhenNotFound } from "./nullWhenNotFound";
import { QueryKeys } from "./queryKeys";

import { createExplorerApi } from "@/services/explorer-api/explorer-api.service";

/** Resolves to null until the indexer has read the network's settings. */
export function useNetworkInfo() {
  return useQuery({
    queryKey: QueryKeys.getNetworkInfoKey(),
    queryFn: async ({ signal }) => (await nullWhenNotFound(createExplorerApi().getNetworkInfo({}, { signal })))?.data ?? null
  });
}
