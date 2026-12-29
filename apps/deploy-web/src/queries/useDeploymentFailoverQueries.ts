import { isApiError } from "@akashnetwork/openapi-sdk";
import { useQueryClient } from "@tanstack/react-query";

import { useServices } from "@src/context/ServicesProvider";
import type { DeploymentFailover, DeploymentFailoverMoves } from "@src/types/deployment-failover";

const MOVING_REFRESH_MS = 15_000;
const MAX_RETRIES = 3;

interface QueryOptions {
  enabled?: boolean;
}

export function useDeploymentFailoverQuery(dseq: string, { enabled = true }: QueryOptions = {}) {
  const { api } = useServices();

  return api.v1.getDeploymentFailover.useQuery({ dseq }, { enabled, retry: retryUnlessNotFound, select: (response): DeploymentFailover => response.data });
}

export function useDeploymentFailoverMovesQuery(dseq: string, { enabled = true }: QueryOptions = {}) {
  const { api } = useServices();

  return api.v1.listDeploymentFailoverMoves.useQuery(
    { dseq },
    {
      enabled,
      retry: retryUnlessNotFound,
      refetchInterval: query => (query.state.data?.data.moves.some(({ status }) => status === "moving") ? MOVING_REFRESH_MS : false),
      select: (response): DeploymentFailoverMoves => response.data
    }
  );
}

export function useUpdateDeploymentFailoverMutation(dseq: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();

  return api.v1.updateDeploymentFailover.useMutation({
    onSuccess: updated => queryClient.setQueryData(api.v1.getDeploymentFailover.getKey({ dseq }), updated)
  });
}

export function useMoveWithoutDataMutation(dseq: string) {
  const { api } = useServices();
  const queryClient = useQueryClient();

  return api.v1.createDeploymentFailoverMove.useMutation({
    onSettled: () => queryClient.invalidateQueries({ queryKey: api.v1.listDeploymentFailoverMoves.getKey({ dseq }) })
  });
}

/** A deployment failover doesn't cover, such as a reservation's, answers 404 every time. */
function retryUnlessNotFound(failureCount: number, error: unknown): boolean {
  return !(isApiError(error) && error.status === 404) && failureCount < MAX_RETRIES;
}
