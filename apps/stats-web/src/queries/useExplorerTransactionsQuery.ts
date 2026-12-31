import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { QueryKeys } from "./queryKeys";

import type { TransactionFilters } from "@/lib/transactionFilters/transactionFilters";
import { toTransactionQuery } from "@/lib/transactionFilters/transactionFilters";
import { createExplorerApi } from "@/services/explorer-api/explorer-api.service";

const TRANSACTIONS_PER_PAGE = 25;
/** About one block. */
const LIVE_REFRESH_MS = 6_000;
const DEFAULT_COUNTED_DAYS = 30;

export function useExplorerTransactions(filters: TransactionFilters, { isLive }: { isLive: boolean }) {
  const query = { ...toTransactionQuery(filters), limit: TRANSACTIONS_PER_PAGE };

  return useQuery({
    queryKey: QueryKeys.getExplorerTransactionsKey(query),
    queryFn: ({ signal }) => createExplorerApi().listTransactions(query, { signal }),
    placeholderData: keepPreviousData,
    refetchInterval: isLive && LIVE_REFRESH_MS,
    refetchOnWindowFocus: isLive
  });
}

export function useTransactionDays(days: number) {
  return useQuery({
    queryKey: QueryKeys.getTransactionDaysKey(days),
    queryFn: async ({ signal }) => (await createExplorerApi().listTransactionDays({ days }, { signal })).data,
    placeholderData: keepPreviousData
  });
}

/** Every message type the chain ever had, with its transactions of the latest `days` days. */
export function useMessageTypes(days = DEFAULT_COUNTED_DAYS) {
  return useQuery({
    queryKey: QueryKeys.getMessageTypesKey(days),
    queryFn: async ({ signal }) => (await createExplorerApi().listMessageTypes({ days }, { signal })).data,
    placeholderData: keepPreviousData
  });
}
