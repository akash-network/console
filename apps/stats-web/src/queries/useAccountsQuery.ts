import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";

import { nullWhenNotFound } from "./nullWhenNotFound";
import { QueryKeys } from "./queryKeys";

import { createExplorerApi } from "@/services/explorer-api/explorer-api.service";

const ACCOUNTS_PER_PAGE = 50;
const ADDRESS_NAMES_FRESH_MS = 60 * 60 * 1000;

export function useAccounts() {
  return useInfiniteQuery({
    queryKey: QueryKeys.getAccountsKey(),
    queryFn: async ({ signal, pageParam: before }) => (await createExplorerApi().listAccounts({ before, limit: ACCOUNTS_PER_PAGE }, { signal })).data,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor ?? undefined
  });
}

/** Resolves to null until the indexer has ranked the accounts. */
export function useAccountDistribution() {
  return useQuery({
    queryKey: QueryKeys.getAccountDistributionKey(),
    queryFn: async ({ signal }) => (await nullWhenNotFound(createExplorerApi().getAccountDistribution({}, { signal })))?.data ?? null
  });
}

export function useActiveAccounts(days: number) {
  return useQuery({
    queryKey: QueryKeys.getActiveAccountsKey(days),
    queryFn: async ({ signal }) => (await createExplorerApi().listActiveAccounts({ days }, { signal })).data,
    placeholderData: keepPreviousData
  });
}

/** One list for every address on a page. An address simply stays without a name while the list is missing. */
export function useAddressName(address: string) {
  const { data: nameByAddress } = useQuery({
    queryKey: QueryKeys.getAddressNamesKey(),
    queryFn: async ({ signal }) => {
      const { data } = await createExplorerApi().listAddressNames({}, { signal });
      return Object.fromEntries(data.map(name => [name.address, name]));
    },
    staleTime: ADDRESS_NAMES_FRESH_MS
  });

  return nameByAddress?.[address];
}
