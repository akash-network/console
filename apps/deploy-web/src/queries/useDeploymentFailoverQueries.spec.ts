import { ApiError } from "@akashnetwork/openapi-sdk";
import { createProxy } from "@akashnetwork/react-query-proxy";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { retryOnServerError } from "@src/services/query-error-policy/query-error-policy";
import type { DeploymentFailoverMove } from "@src/types/deployment-failover";
import {
  useDeploymentFailoverMovesQuery,
  useDeploymentFailoverQuery,
  useMoveWithoutDataMutation,
  useUpdateDeploymentFailoverMutation
} from "./useDeploymentFailoverQueries";

import { act, waitFor } from "@testing-library/react";
import { buildDeploymentFailover, buildDeploymentFailoverMove } from "@tests/seeders/deploymentFailover";
import { type RenderAppHookOptions, setupQuery } from "@tests/unit/query-client";

type ApiService = ReturnType<NonNullable<NonNullable<RenderAppHookOptions["services"]>["api"]>>;

describe("deployment failover queries", () => {
  it("reads the failover of the deployment", async () => {
    const { result, getDeploymentFailover } = setup(() => useDeploymentFailoverQuery("123"));

    await waitFor(() => expect(result.current.data).toEqual(buildDeploymentFailover()));

    expect(getDeploymentFailover).toHaveBeenCalledWith({ dseq: "123" });
  });

  it.each([403, 404])("asks once for a deployment whose failover the api refuses with %s", async status => {
    const { result, getDeploymentFailover, listDeploymentFailoverMoves } = setup(
      () => [useDeploymentFailoverQuery("123"), useDeploymentFailoverMovesQuery("123")],
      { failure: new ApiError(status, {}, "GET") }
    );

    await waitFor(() => expect(result.current.map(({ isError }) => isError)).toEqual([true, true]));

    expect(getDeploymentFailover).toHaveBeenCalledTimes(1);
    expect(listDeploymentFailoverMoves).toHaveBeenCalledTimes(1);
  });

  it("asks for nothing while disabled", () => {
    const { getDeploymentFailover, listDeploymentFailoverMoves } = setup(() => [
      useDeploymentFailoverQuery("123", { enabled: false }),
      useDeploymentFailoverMovesQuery("123", { enabled: false })
    ]);

    expect(getDeploymentFailover).not.toHaveBeenCalled();
    expect(listDeploymentFailoverMoves).not.toHaveBeenCalled();
  });

  it.each([
    { state: "keeps reading the moves while one is under way", move: { status: "moving" as const }, isRefreshed: true },
    { state: "keeps reading the moves while a domain waits for its update", move: movedWithDomains("updated", "pending"), isRefreshed: true },
    { state: "reads the moves once when every domain is settled", move: movedWithDomains("updated", "manual"), isRefreshed: false },
    { state: "reads the moves once when none is under way", move: movedWithDomains(), isRefreshed: false }
  ])("$state", async ({ move, isRefreshed }) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { result, listDeploymentFailoverMoves } = setup(() => useDeploymentFailoverMovesQuery("123"), {
        moves: [buildDeploymentFailoverMove(movedWithDomains()), buildDeploymentFailoverMove(move)]
      });
      await waitFor(() => expect(result.current.data?.moves).toHaveLength(2));

      await act(async () => await vi.advanceTimersByTimeAsync(16_000));

      expect(listDeploymentFailoverMoves).toHaveBeenCalledTimes(isRefreshed ? 2 : 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops reading the moves once a read is refused, even with one under way", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { result, listDeploymentFailoverMoves } = setup(() => useDeploymentFailoverMovesQuery("123"), {
        moves: [buildDeploymentFailoverMove({ status: "moving" })]
      });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      listDeploymentFailoverMoves.mockRejectedValue(new ApiError(404, {}, "GET"));

      await act(async () => await vi.advanceTimersByTimeAsync(60_000));

      expect(result.current.isError).toBe(true);
      expect(result.current.data?.moves).toHaveLength(1);
      expect(listDeploymentFailoverMoves).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a changed switch without reading it again", async () => {
    const { result, getDeploymentFailover, updateDeploymentFailover } = setup(() => ({
      query: useDeploymentFailoverQuery("123"),
      mutation: useUpdateDeploymentFailoverMutation()
    }));
    await waitFor(() => expect(result.current.query.data?.isEnabled).toBe(false));

    await act(() => result.current.mutation.mutateAsync({ dseq: "123", data: { isEnabled: true } }));

    await waitFor(() => expect(result.current.query.data?.isEnabled).toBe(true));
    expect(updateDeploymentFailover).toHaveBeenCalledWith({ dseq: "123", data: { isEnabled: true } });
    expect(getDeploymentFailover).toHaveBeenCalledTimes(1);
  });

  it("reads the moves again after moving without the data", async () => {
    const { result, listDeploymentFailoverMoves, createDeploymentFailoverMove } = setup(() => ({
      query: useDeploymentFailoverMovesQuery("123"),
      mutation: useMoveWithoutDataMutation()
    }));
    await waitFor(() => expect(result.current.query.isSuccess).toBe(true));

    await act(() => result.current.mutation.mutateAsync({ dseq: "123", data: { acceptsDataLoss: true } }));

    expect(createDeploymentFailoverMove).toHaveBeenCalledWith({ dseq: "123", data: { acceptsDataLoss: true } });
    await waitFor(() => expect(listDeploymentFailoverMoves).toHaveBeenCalledTimes(2));
  });

  function movedWithDomains(...states: DeploymentFailoverMove["domains"][number]["state"][]) {
    return { status: "moved" as const, domains: states.map((state, index) => ({ domain: `${index}.example.com`, toHost: null, state })) };
  }

  function setup<T>(useHook: () => T, input: { moves?: DeploymentFailoverMove[]; failure?: Error } = {}) {
    const getDeploymentFailover = vi.fn(async (_params: unknown) => {
      if (input.failure) throw input.failure;
      return { data: buildDeploymentFailover() };
    });
    const listDeploymentFailoverMoves = vi.fn(async (_params: unknown) => {
      if (input.failure) throw input.failure;
      return { data: { canMoveWithoutData: false, moves: input.moves ?? [] } };
    });
    const updateDeploymentFailover = vi.fn(async (_params: unknown) => ({ data: buildDeploymentFailover({ isEnabled: true }) }));
    const createDeploymentFailoverMove = vi.fn(async (_params: unknown) => ({ data: { canMoveWithoutData: false, moves: [] } }));
    const api = createProxy({
      v1: { getDeploymentFailover, listDeploymentFailoverMoves, updateDeploymentFailover, createDeploymentFailoverMove }
    }) as unknown as ApiService;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: retryOnServerError } } });
    const hook = setupQuery(useHook, { services: { api: () => api, queryClient: () => queryClient } });

    return { ...hook, getDeploymentFailover, listDeploymentFailoverMoves, updateDeploymentFailover, createDeploymentFailoverMove };
  }
});
