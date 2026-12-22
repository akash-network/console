import { isApiError } from "@akashnetwork/openapi-sdk";
import { useQuery } from "@tanstack/react-query";

import { QueryKeys } from "./queryKeys";

import { createExplorerApi } from "@/services/explorer-api/explorer-api.service";

const DEPOSIT_LIMIT = 100;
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
