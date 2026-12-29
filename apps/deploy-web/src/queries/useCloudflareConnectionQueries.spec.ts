import { createProxy } from "@akashnetwork/react-query-proxy";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import type { CloudflareConnection } from "@src/types/cloudflare-connection";
import {
  DEPLOYMENT_FAILOVER_QUERY_KEY,
  useCloudflareConnectionQuery,
  useConnectCloudflareMutation,
  useDisconnectCloudflareMutation
} from "./useCloudflareConnectionQueries";

import { act, waitFor } from "@testing-library/react";
import { type RenderAppHookOptions, setupQuery } from "@tests/unit/query-client";

type ApiService = ReturnType<NonNullable<NonNullable<RenderAppHookOptions["services"]>["api"]>>;

const CONNECTION: CloudflareConnection = { domains: ["example.com"], connectedAt: "2027-01-01T00:00:00.000Z", tokenExpiresAt: null };

describe("Cloudflare connection queries", () => {
  it.each([CONNECTION, null])("reads the connection: %j", async connection => {
    const { result } = setup(() => useCloudflareConnectionQuery(), { connection });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(result.current.data).toEqual(connection);
  });

  it("asks for nothing while disabled", () => {
    const { getCloudflareConnection } = setup(() => useCloudflareConnectionQuery({ enabled: false }));

    expect(getCloudflareConnection).not.toHaveBeenCalled();
  });

  it("connects, refreshes what depends on it and forgets the token", async () => {
    const { result, updateCloudflareConnection, refreshedKeys, connectionKey, queryClient, unmount } = setup(() => useConnectCloudflareMutation());

    await act(() => result.current.mutateAsync({ data: { token: "placeholder" } }));

    expect(updateCloudflareConnection).toHaveBeenCalledWith({ data: { token: "placeholder" } });
    expect(refreshedKeys()).toEqual([connectionKey, DEPLOYMENT_FAILOVER_QUERY_KEY]);

    unmount();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toEqual([]));
  });

  it("disconnects and refreshes what depends on it", async () => {
    const { result, deleteCloudflareConnection, refreshedKeys, connectionKey } = setup(() => useDisconnectCloudflareMutation());

    await act(() => result.current.mutateAsync(undefined));

    expect(deleteCloudflareConnection).toHaveBeenCalledTimes(1);
    expect(refreshedKeys()).toEqual([connectionKey, DEPLOYMENT_FAILOVER_QUERY_KEY]);
  });

  it("shares its key prefix with the failover reads it refreshes", () => {
    const { api } = setup(() => null);

    expect(api.v1.getDeploymentFailover.getKey({ dseq: "123" }).slice(0, 2)).toEqual([...DEPLOYMENT_FAILOVER_QUERY_KEY]);
  });

  function setup<T>(useHook: () => T, input: { connection?: CloudflareConnection | null } = {}) {
    const getCloudflareConnection = vi.fn(async (_params: unknown) => ({ data: input.connection ?? null }));
    const updateCloudflareConnection = vi.fn(async (_params: unknown) => ({ data: CONNECTION }));
    const deleteCloudflareConnection = vi.fn(async (_params: unknown) => undefined);
    const getDeploymentFailover = vi.fn();
    const api = createProxy({
      v1: { getCloudflareConnection, updateCloudflareConnection, deleteCloudflareConnection, getDeploymentFailover }
    }) as unknown as ApiService;
    const queryClient = new QueryClient();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const hook = setupQuery(useHook, { services: { api: () => api, queryClient: () => queryClient } });

    return {
      ...hook,
      api,
      queryClient,
      connectionKey: api.v1.getCloudflareConnection.getKey(),
      getCloudflareConnection,
      updateCloudflareConnection,
      deleteCloudflareConnection,
      refreshedKeys: () => invalidateQueries.mock.calls.map(([filters]) => filters?.queryKey)
    };
  }
});
