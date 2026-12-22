import { isApiError } from "@akashnetwork/openapi-sdk";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";

import { QueryKeys } from "./queryKeys";

import type { VoteOption } from "@/services/explorer-api/explorer-api.service";
import { createExplorerApi } from "@/services/explorer-api/explorer-api.service";

const DEPOSIT_LIMIT = 100;
const VOTES_PER_PAGE = 50;
const MAX_RETRIES = 3;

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
    retry: MAX_RETRIES
  });
}

export function useProposalDeposits(id: number) {
  return useQuery({
    queryKey: QueryKeys.getProposalDepositsKey(id),
    queryFn: async ({ signal }) => (await createExplorerApi().listProposalDeposits({ id, limit: DEPOSIT_LIMIT }, { signal })).data
  });
}

export function useProposalVotes(id: number, option: VoteOption | undefined) {
  return useInfiniteQuery({
    queryKey: QueryKeys.getProposalVotesKey(id, option),
    queryFn: async ({ signal, pageParam: before }) =>
      (await createExplorerApi().listProposalVotes({ id, option, before, limit: VOTES_PER_PAGE }, { signal })).data,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor ?? undefined
  });
}

export function useProposalValidatorVotes(id: number) {
  return useQuery({
    queryKey: QueryKeys.getProposalValidatorVotesKey(id),
    queryFn: async ({ signal }) => (await createExplorerApi().listProposalValidatorVotes({ id }, { signal })).data
  });
}
