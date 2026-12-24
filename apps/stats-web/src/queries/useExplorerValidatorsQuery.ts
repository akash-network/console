import { useQuery } from "@tanstack/react-query";

import { QueryKeys } from "./queryKeys";

import { createExplorerApi } from "@/services/explorer-api/explorer-api.service";

/** The indexer's validators, active and inactive, with the uptime and voting record that console-api's own list lacks. */
export function useExplorerValidators() {
  return useQuery({
    queryKey: QueryKeys.getExplorerValidatorsKey(),
    queryFn: async ({ signal }) => (await createExplorerApi().listValidators({}, { signal })).data
  });
}
