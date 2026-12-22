import { useQuery } from "@tanstack/react-query";
import axios from "axios";

import { QueryKeys } from "./queryKeys";

import { ApiUrlService } from "@/lib/apiUtils";
import type { ProposalSummary } from "@/types";

async function getProposals(): Promise<ProposalSummary[]> {
  const response = await axios.get(ApiUrlService.proposals());
  return response.data;
}

export function useProposals() {
  return useQuery<ProposalSummary[], Error>({
    queryKey: QueryKeys.getProposalsKey(),
    queryFn: getProposals
  });
}
