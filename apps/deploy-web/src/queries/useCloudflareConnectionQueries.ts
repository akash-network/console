import { useQueryClient } from "@tanstack/react-query";

import { useServices } from "@src/context/ServicesProvider";
import { SKIP_REPORTING_REFUSED_INPUT } from "@src/services/query-error-policy/query-error-policy";
import type { CloudflareConnection } from "@src/types/cloudflare-connection";

/** Equals `api.v1.getDeploymentFailover.getKey()`, the prefix of the reads that say which domains Console can update. */
export const DEPLOYMENT_FAILOVER_QUERY_KEY = ["v1", "getDeploymentFailover"] as const;

interface QueryOptions {
  enabled?: boolean;
}

export function useCloudflareConnectionQuery({ enabled = true }: QueryOptions = {}) {
  const { api } = useServices();

  return api.v1.getCloudflareConnection.useQuery(undefined, { enabled, select: (response): CloudflareConnection | null => response.data });
}

export function useCloudflareDomainsQuery() {
  const { api } = useServices();

  return api.v1.listCloudflareDomains.useQuery(undefined, { select: (response): string[] => response.data.domains });
}

export function useChooseCloudflareDomainsMutation() {
  const { api } = useServices();
  const refreshConnection = useRefreshConnection();

  return api.v1.updateCloudflareDomains.useMutation({ meta: SKIP_REPORTING_REFUSED_INPUT, onSuccess: refreshConnection });
}

/** Kept out of the mutation cache once it settles, because its variables hold the token. */
export function useConnectCloudflareMutation() {
  const { api } = useServices();
  const refreshConnection = useRefreshConnection();

  return api.v1.updateCloudflareConnection.useMutation({ gcTime: 0, meta: SKIP_REPORTING_REFUSED_INPUT, onSuccess: refreshConnection });
}

export function useDisconnectCloudflareMutation() {
  const { api } = useServices();
  const refreshConnection = useRefreshConnection();

  return api.v1.deleteCloudflareConnection.useMutation({ onSuccess: refreshConnection });
}

function useRefreshConnection() {
  const { api } = useServices();
  const queryClient = useQueryClient();

  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: api.v1.getCloudflareConnection.getKey() }),
      queryClient.invalidateQueries({ queryKey: api.v1.listCloudflareDomains.getKey() }),
      queryClient.invalidateQueries({ queryKey: DEPLOYMENT_FAILOVER_QUERY_KEY })
    ]);
  };
}
