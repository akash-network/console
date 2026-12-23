import { useQuery } from "@tanstack/react-query";

import { QueryKeys } from "./queryKeys";

import { createExplorerApi } from "@/services/explorer-api/explorer-api.service";

/** Every few blocks, so rewards keep growing on the page. */
const REFRESH_MS = 30_000;

export function useAddressHoldings(address: string) {
  return useQuery({
    queryKey: QueryKeys.getAddressHoldingsKey(address),
    queryFn: async ({ signal }) => (await createExplorerApi().listAddressHoldings({ address }, { signal })).data,
    refetchInterval: REFRESH_MS
  });
}
