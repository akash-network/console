import { useInfiniteQuery, useQuery } from "@tanstack/react-query";

import { QueryKeys } from "./queryKeys";

import { createExplorerApi } from "@/services/explorer-api/explorer-api.service";

const BLOCKS_PER_PAGE = 10;
/** Every few blocks, so the grid of signed blocks keeps moving. */
const REFRESH_MS = 30_000;

export function useValidator(operatorAddress: string) {
  return useQuery({
    queryKey: QueryKeys.getExplorerValidatorKey(operatorAddress),
    queryFn: async ({ signal }) => (await createExplorerApi().getValidator({ operatorAddress }, { signal })).data,
    refetchInterval: REFRESH_MS
  });
}

export function useValidatorBlocks(operatorAddress: string) {
  return useInfiniteQuery({
    queryKey: QueryKeys.getValidatorBlocksKey(operatorAddress),
    queryFn: async ({ signal, pageParam: before }) =>
      (await createExplorerApi().listValidatorBlocks({ operatorAddress, before, limit: BLOCKS_PER_PAGE }, { signal })).data,
    initialPageParam: undefined as number | undefined,
    getNextPageParam: page => page.nextCursor ?? undefined
  });
}
