import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";

import { nullWhenNotFound } from "./nullWhenNotFound";
import { QueryKeys } from "./queryKeys";

import type { StakeChangeFilter } from "@/services/explorer-api/explorer-api.service";
import { createExplorerApi } from "@/services/explorer-api/explorer-api.service";

const BLOCKS_PER_PAGE = 10;
const STAKE_ROWS_PER_PAGE = 10;
/** Every few blocks, so the grid of signed blocks keeps moving. */
const REFRESH_MS = 30_000;

/** Resolves to null for a validator that does not exist. */
export function useValidator(operatorAddress: string) {
  return useQuery({
    queryKey: QueryKeys.getExplorerValidatorKey(operatorAddress),
    queryFn: async ({ signal }) => (await nullWhenNotFound(createExplorerApi().getValidator({ operatorAddress }, { signal })))?.data ?? null,
    refetchInterval: REFRESH_MS
  });
}

export function useValidatorProposalVotes(operatorAddress: string) {
  return useQuery({
    queryKey: QueryKeys.getValidatorProposalVotesKey(operatorAddress),
    queryFn: async ({ signal }) => (await createExplorerApi().listValidatorProposalVotes({ operatorAddress }, { signal })).data
  });
}

export function useValidatorStakeFlows(operatorAddress: string, days: number) {
  return useQuery({
    queryKey: QueryKeys.getValidatorStakeFlowsKey(operatorAddress, days),
    queryFn: async ({ signal }) => (await createExplorerApi().listValidatorStakeFlows({ operatorAddress, days }, { signal })).data,
    placeholderData: keepPreviousData
  });
}

export function useValidatorPowerHistory(operatorAddress: string, days: number) {
  return useQuery({
    queryKey: QueryKeys.getValidatorPowerHistoryKey(operatorAddress, days),
    queryFn: async ({ signal }) => (await createExplorerApi().listValidatorPowerHistory({ operatorAddress, days }, { signal })).data,
    placeholderData: keepPreviousData
  });
}

export function usePowerHistory(days: number) {
  return useQuery({
    queryKey: QueryKeys.getPowerHistoryKey(days),
    queryFn: async ({ signal }) => (await createExplorerApi().listPowerHistory({ days }, { signal })).data,
    placeholderData: keepPreviousData
  });
}

export function useValidatorDelegators(operatorAddress: string) {
  return useInfiniteQuery({
    queryKey: QueryKeys.getValidatorDelegatorsKey(operatorAddress),
    queryFn: async ({ signal, pageParam: before }) =>
      (await createExplorerApi().listValidatorDelegators({ operatorAddress, before, limit: STAKE_ROWS_PER_PAGE }, { signal })).data,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor ?? undefined
  });
}

export function useValidatorStakeChanges(operatorAddress: string, type: StakeChangeFilter | undefined) {
  return useInfiniteQuery({
    queryKey: QueryKeys.getValidatorStakeChangesKey(operatorAddress, type),
    queryFn: async ({ signal, pageParam: before }) =>
      (await createExplorerApi().listValidatorStakeChanges({ operatorAddress, type, before, limit: STAKE_ROWS_PER_PAGE }, { signal })).data,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor ?? undefined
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
