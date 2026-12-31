import { createProxy } from "@akashnetwork/react-query-proxy";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import type { CloudflareConnection } from "@src/types/cloudflare-connection";
import {
  DEPLOYMENT_FAILOVER_QUERY_KEY,
  useChooseCloudflareDomainsMutation,
  useCloudflareConnectionQuery,
  useCloudflareDomainsQuery,
  useCompleteCloudflareAuthorizationMutation,
  useConnectCloudflareMutation,
  useDisconnectCloudflareMutation,
  useStartCloudflareAuthorizationMutation
} from "./useCloudflareConnectionQueries";

import { act, waitFor } from "@testing-library/react";
import { type RenderAppHookOptions, setupQuery } from "@tests/unit/query-client";

type ApiService = ReturnType<NonNullable<NonNullable<RenderAppHookOptions["services"]>["api"]>>;

const CONNECTION: CloudflareConnection = {
  method: "api_token",
  domains: ["example.com"],
  needsReconnecting: false,
  connectedAt: "2027-01-01T00:00:00.000Z",
  tokenExpiresAt: null
};

describe("Cloudflare connection queries", () => {
  it.each([
    { connection: CONNECTION, canAuthorize: true },
    { connection: null, canAuthorize: false }
  ])("reads the connection and whether Console can be authorized: %j", async state => {
    const { result } = setup(() => useCloudflareConnectionQuery(), state);

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(result.current.data).toEqual(state);
  });

  it("asks for nothing while disabled", () => {
    const { getCloudflareConnection } = setup(() => useCloudflareConnectionQuery({ enabled: false }));

    expect(getCloudflareConnection).not.toHaveBeenCalled();
  });

  it("connects, refreshes what depends on it and forgets the token", async () => {
    const { result, updateCloudflareConnection, refreshedKeys, connectionKey, domainsKey, queryClient, unmount } = setup(() => useConnectCloudflareMutation());

    await act(() => result.current.mutateAsync({ data: { token: "placeholder" } }));

    expect(updateCloudflareConnection).toHaveBeenCalledWith({ data: { token: "placeholder" } });
    expect(refreshedKeys()).toEqual([connectionKey, domainsKey, DEPLOYMENT_FAILOVER_QUERY_KEY]);

    unmount();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toEqual([]));
  });

  it("asks where to authorize Console", async () => {
    const { result, createCloudflareAuthorization } = setup(() => useStartCloudflareAuthorizationMutation());

    expect(await act(() => result.current.mutateAsync(undefined))).toEqual({ data: { url: "https://dash.cloudflare.com/oauth2/auth" } });
    expect(createCloudflareAuthorization).toHaveBeenCalledTimes(1);
  });

  it("completes an authorization, refreshes what depends on it and forgets what Cloudflare sent", async () => {
    const { result, updateCloudflareAuthorization, refreshedKeys, connectionKey, domainsKey, queryClient, unmount } = setup(() =>
      useCompleteCloudflareAuthorizationMutation()
    );

    await act(() => result.current.mutateAsync({ data: { code: "code", state: "state" } }));

    expect(updateCloudflareAuthorization).toHaveBeenCalledWith({ data: { code: "code", state: "state" } });
    expect(refreshedKeys()).toEqual([connectionKey, domainsKey, DEPLOYMENT_FAILOVER_QUERY_KEY]);

    unmount();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toEqual([]));
  });

  it("lists the domains there are to choose from", async () => {
    const { result } = setup(() => useCloudflareDomainsQuery());

    await waitFor(() => expect(result.current.data).toEqual(["example.com", "example.org"]));
  });

  it("chooses domains and refreshes what depends on them", async () => {
    const { result, updateCloudflareDomains, refreshedKeys, connectionKey, domainsKey } = setup(() => useChooseCloudflareDomainsMutation());

    await act(() => result.current.mutateAsync({ data: { domains: ["example.com"] } }));

    expect(updateCloudflareDomains).toHaveBeenCalledWith({ data: { domains: ["example.com"] } });
    expect(refreshedKeys()).toEqual([connectionKey, domainsKey, DEPLOYMENT_FAILOVER_QUERY_KEY]);
  });

  it("disconnects and refreshes what depends on it", async () => {
    const { result, deleteCloudflareConnection, refreshedKeys, connectionKey, domainsKey } = setup(() => useDisconnectCloudflareMutation());

    await act(() => result.current.mutateAsync(undefined));

    expect(deleteCloudflareConnection).toHaveBeenCalledTimes(1);
    expect(refreshedKeys()).toEqual([connectionKey, domainsKey, DEPLOYMENT_FAILOVER_QUERY_KEY]);
  });

  it("shares its key prefix with the failover reads it refreshes", () => {
    const { api } = setup(() => null);

    expect(api.v1.getDeploymentFailover.getKey({ dseq: "123" }).slice(0, 2)).toEqual([...DEPLOYMENT_FAILOVER_QUERY_KEY]);
  });

  function setup<T>(useHook: () => T, input: { connection?: CloudflareConnection | null; canAuthorize?: boolean } = {}) {
    const getCloudflareConnection = vi.fn(async (_params: unknown) => ({
      data: input.connection ?? null,
      meta: { canAuthorize: input.canAuthorize ?? false }
    }));
    const updateCloudflareConnection = vi.fn(async (_params: unknown) => ({ data: CONNECTION }));
    const deleteCloudflareConnection = vi.fn(async (_params: unknown) => undefined);
    const listCloudflareDomains = vi.fn(async (_params: unknown) => ({ data: { domains: ["example.com", "example.org"] } }));
    const updateCloudflareDomains = vi.fn(async (_params: unknown) => ({ data: CONNECTION }));
    const createCloudflareAuthorization = vi.fn(async (_params: unknown) => ({ data: { url: "https://dash.cloudflare.com/oauth2/auth" } }));
    const updateCloudflareAuthorization = vi.fn(async (_params: unknown) => ({ data: CONNECTION }));
    const getDeploymentFailover = vi.fn();
    const api = createProxy({
      v1: {
        getCloudflareConnection,
        updateCloudflareConnection,
        deleteCloudflareConnection,
        listCloudflareDomains,
        updateCloudflareDomains,
        createCloudflareAuthorization,
        updateCloudflareAuthorization,
        getDeploymentFailover
      }
    }) as unknown as ApiService;
    const queryClient = new QueryClient();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const hook = setupQuery(useHook, { services: { api: () => api, queryClient: () => queryClient } });

    return {
      createCloudflareAuthorization,
      updateCloudflareAuthorization,
      ...hook,
      api,
      queryClient,
      connectionKey: api.v1.getCloudflareConnection.getKey(),
      domainsKey: api.v1.listCloudflareDomains.getKey(),
      updateCloudflareDomains,
      getCloudflareConnection,
      updateCloudflareConnection,
      deleteCloudflareConnection,
      refreshedKeys: () => invalidateQueries.mock.calls.map(([filters]) => filters?.queryKey)
    };
  }
});
