import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { QueryKeys } from "./queryKeys";

import type { ProposalFilters } from "@/lib/proposals";
import { createExplorerApi } from "@/services/explorer-api/explorer-api.service";

export function useProposals(input: ProposalFilters & { limit: number }) {
  return useQuery({
    queryKey: QueryKeys.getProposalsKey(input),
    queryFn: async ({ signal }) => (await createExplorerApi().listProposals(input, { signal })).data,
    placeholderData: keepPreviousData
  });
}
