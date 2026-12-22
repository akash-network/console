import { isApiError } from "@akashnetwork/openapi-sdk";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";

import { QueryKeys } from "./queryKeys";

import { isResultPending } from "@/lib/proposals";
import type { VoteOption } from "@/services/explorer-api/explorer-api.service";
import { createExplorerApi } from "@/services/explorer-api/explorer-api.service";

const DEPOSIT_LIMIT = 100;
const VOTES_PER_PAGE = 50;
const MAX_RETRIES = 3;
const PENDING_RESULT_REFRESH_MS = 15_000;

/** Resolves to null for a proposal that does not exist, which no retry would change. */
export function useProposal(id: number) {
  return useQuery({
    queryKey: QueryKeys.getProposalKey(id),
    queryFn: async ({ signal }) => {
      try {
        return (await createExplorerApi().getProposal({ id }, { signal })).data;
      } catch (error) {
        if (isApiError(error) && error.status === 404) return null;
        throw error;
      }
    },
    retry: MAX_RETRIES,
    refetchInterval: ({ state: { data } }) => (data && isResultPending(data) ? PENDING_RESULT_REFRESH_MS : false)
  });
}

export function useProposalDeposits({ id, isOpen }: { id: number; isOpen: boolean }) {
  return useQuery({
    queryKey: QueryKeys.getProposalDepositsKey(id),
    queryFn: async ({ signal }) => (await createExplorerApi().listProposalDeposits({ id, limit: DEPOSIT_LIMIT }, { signal })).data,
    refetchInterval: isOpen && PENDING_RESULT_REFRESH_MS
  });
}

export function useProposalVotes({ id, option, isOpen }: { id: number; option: VoteOption | undefined; isOpen: boolean }) {
  return useInfiniteQuery({
    queryKey: QueryKeys.getProposalVotesKey(id, option),
    queryFn: async ({ signal, pageParam: before }) =>
      (await createExplorerApi().listProposalVotes({ id, option, before, limit: VOTES_PER_PAGE }, { signal })).data,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor ?? undefined,
    refetchInterval: isOpen && PENDING_RESULT_REFRESH_MS
  });
}

export function useProposalValidatorVotes({ id, isOpen }: { id: number; isOpen: boolean }) {
  return useQuery({
    queryKey: QueryKeys.getProposalValidatorVotesKey(id),
    queryFn: async ({ signal }) => (await createExplorerApi().listProposalValidatorVotes({ id }, { signal })).data,
    refetchInterval: isOpen && PENDING_RESULT_REFRESH_MS
  });
}
