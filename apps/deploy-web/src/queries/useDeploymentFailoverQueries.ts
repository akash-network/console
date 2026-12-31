import { useQueryClient } from "@tanstack/react-query";

import { useServices } from "@src/context/ServicesProvider";
import type { DeploymentFailover, DeploymentFailoverMove, DeploymentFailoverMoves } from "@src/types/deployment-failover";

const MOVING_REFRESH_MS = 15_000;

interface QueryOptions {
  enabled?: boolean;
}

export function useDeploymentFailoverQuery(dseq: string, { enabled = true }: QueryOptions = {}) {
  const { api } = useServices();

  return api.v1.getDeploymentFailover.useQuery({ dseq }, { enabled, select: (response): DeploymentFailover => response.data });
}

export function useDeploymentFailoverMovesQuery(dseq: string, { enabled = true }: QueryOptions = {}) {
  const { api } = useServices();

  return api.v1.listDeploymentFailoverMoves.useQuery(
    { dseq },
    {
      enabled,
      refetchInterval: ({ state }) => (state.status === "success" && state.data?.data.moves.some(isUnsettled) ? MOVING_REFRESH_MS : false),
      select: (response): DeploymentFailoverMoves => response.data
    }
  );
}

function isUnsettled({ status, domains }: DeploymentFailoverMove) {
  return status === "moving" || domains.some(({ state }) => state === "pending");
}

export function useUpdateDeploymentFailoverMutation() {
  const { api } = useServices();
  const queryClient = useQueryClient();

  return api.v1.updateDeploymentFailover.useMutation({
    onSuccess: (updated, { dseq }) => queryClient.setQueryData(api.v1.getDeploymentFailover.getKey({ dseq }), updated)
  });
}

export function useMoveWithoutDataMutation() {
  const { api } = useServices();
  const queryClient = useQueryClient();

  return api.v1.createDeploymentFailoverMove.useMutation({
    onSettled: (_moves, _error, { dseq }) => queryClient.invalidateQueries({ queryKey: api.v1.listDeploymentFailoverMoves.getKey({ dseq }) })
  });
}
