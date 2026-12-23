import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ReservationDeploy } from "@src/components/reservations/ReservationDeployContext";
import { BID_POLL_INTERVAL } from "@src/queries/useListBids";
import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { PlacementType } from "@src/types";
import type { ApiProviderList } from "@src/types/provider";
import type { DeploymentFlow, DeploymentFlowPhase } from "../useDeploymentFlow/useDeploymentFlow";
import type { DEPENDENCIES } from "./useRecommendedProviders";
import { RECOMMENDATION_SETTLE_MS, useRecommendedProviders } from "./useRecommendedProviders";

import { act, renderHook } from "@testing-library/react";

type Bid = DeploymentFlow["bids"][number];

describe(useRecommendedProviders.name, () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("selects the cheapest bid once the first bids have had time to come in", () => {
    const { recommendProvider, settle } = setup({ bids: [bid("akash1dear", 300), bid("akash1cheap", 100), bid("akash1mid", 200)] });

    settle();

    expect(recommendProvider).toHaveBeenCalledTimes(1);
    expect(recommendProvider).toHaveBeenCalledWith("web", "akash1cheap/42/1/1");
  });

  it("selects only the reservation's provider when deploying on a reservation, however cheap another bid is", () => {
    const { recommendProvider, settle } = setup({ bids: [bid("akash1cheap", 100), bid("akash1reserved", 300)], reservedProvider: "akash1reserved" });

    settle();

    expect(recommendProvider).toHaveBeenCalledTimes(1);
    expect(recommendProvider).toHaveBeenCalledWith("web", "akash1reserved/42/1/1");
  });

  it("selects nothing on a reservation whose provider doesn't bid", () => {
    const { recommendProvider, settle } = setup({ bids: [bid("akash1cheap", 100)], reservedProvider: "akash1reserved" });

    settle();

    expect(recommendProvider).not.toHaveBeenCalled();
  });

  it("waits for the reservation the link asks for to load before selecting, then selects only its provider", () => {
    const { recommendProvider, settle, update } = setup({
      bids: [bid("akash1cheap", 100), bid("akash1reserved", 300)],
      isReservationPending: true
    });

    settle();
    expect(recommendProvider).not.toHaveBeenCalled();

    update({ isReservationPending: false, reservedProvider: "akash1reserved" });
    settle();
    expect(recommendProvider).toHaveBeenCalledTimes(1);
    expect(recommendProvider).toHaveBeenCalledWith("web", "akash1reserved/42/1/1");
  });

  it("chooses nothing before then, so the first provider to answer is not taken by default", () => {
    const { recommendProvider, advance } = setup({ bids: [bid("akash1dear", 300)] });

    advance(RECOMMENDATION_SETTLE_MS - 1);

    expect(recommendProvider).not.toHaveBeenCalled();
  });

  it("counts the wait from the first bid rather than from when the page opened", () => {
    const { recommendProvider, advance, update } = setup({ bids: [] });
    advance(RECOMMENDATION_SETTLE_MS);

    update({ bids: [bid("akash1cheap", 100)] });
    advance(RECOMMENDATION_SETTLE_MS - 1);
    expect(recommendProvider).not.toHaveBeenCalled();
    advance(1);

    expect(recommendProvider).toHaveBeenCalledWith("web", "akash1cheap/42/1/1");
  });

  it("waits again for the bids of a new deployment", () => {
    const { recommendProvider, settle, update } = setup({ bids: [bid("akash1old", 100)], selections: { web: "akash1old/42/1/1" } });
    settle();

    update({ dseq: "43", selections: {}, bids: [bid("akash1new", 100, { dseq: "43" })] });
    expect(recommendProvider).not.toHaveBeenCalled();
    settle();

    expect(recommendProvider).toHaveBeenCalledWith("web", "akash1new/43/1/1");
  });

  it("leaves no wait running after the page is left", () => {
    const { unmount } = setup({ bids: [bid("akash1cheap", 100)] });

    unmount();

    expect(vi.getTimerCount()).toBe(0);
  });

  it("selects the only bid there is", () => {
    const { recommendProvider, settle } = setup({ bids: [bid("akash1only", 100)] });

    settle();

    expect(recommendProvider).toHaveBeenCalledWith("web", "akash1only/42/1/1");
  });

  it("passes over a cheaper provider that does not answer", () => {
    const { recommendProvider, settle } = setup({ bids: [bid("akash1dear", 300), bid("akash1down", 100), bid("akash1mid", 200)], down: ["akash1down"] });

    settle();

    expect(recommendProvider).toHaveBeenCalledWith("web", "akash1mid/42/1/1");
  });

  it("asks for candidates in price order to be taken in that order, and keeps asking until one answers", () => {
    const { useFirstReachableProviders, settle } = setup({ bids: [bid("akash1dear", 300), bid("akash1cheap", 100)], down: ["akash1cheap", "akash1dear"] });

    settle();

    const [requests, options] = useFirstReachableProviders.mock.lastCall!;
    expect(requests.map(request => request.placementKey)).toEqual(["42/1/recommended"]);
    expect(requests[0].providers.map(provider => provider.owner)).toEqual(["akash1cheap", "akash1dear"]);
    expect(options).toEqual({ enabled: true, gcTime: 0, refetchInterval: BID_POLL_INTERVAL, preferListOrder: true });
  });

  it("ignores a bid that is no longer open", () => {
    const { recommendProvider, settle } = setup({ bids: [bid("akash1closed", 1, { state: "closed" }), bid("akash1open", 100)] });

    settle();

    expect(recommendProvider).toHaveBeenCalledWith("web", "akash1open/42/1/1");
  });

  it("leaves a placement the user already picked for alone, however cheap a later bid is", () => {
    const { recommendProvider, settle, update } = setup({ bids: [bid("akash1mine", 300)], selections: { web: "akash1mine/42/1/1" } });

    update({ bids: [bid("akash1mine", 300), bid("akash1late", 1)] });
    settle();

    expect(recommendProvider).not.toHaveBeenCalled();
  });

  it("does not replace a provider the user picked once its bid is gone", () => {
    const { recommendProvider, settle, update, result } = setup({ bids: [bid("akash1mine", 300), bid("akash1cheap", 100)] });

    act(() => result.current.rememberUserPick("web"));
    update({ selections: {} });
    settle();

    expect(recommendProvider).not.toHaveBeenCalled();
  });

  it("recommends again for a new deployment whose placement the user picked for on the last one", () => {
    const { recommendProvider, settle, update, result } = setup({ bids: [bid("akash1mine", 300)] });

    act(() => result.current.rememberUserPick("web"));
    update({ dseq: "43", bids: [bid("akash1cheap", 100, { dseq: "43" })] });
    settle();

    expect(recommendProvider).toHaveBeenCalledWith("web", "akash1cheap/43/1/1");
  });

  it("recommends another provider when the recommended bid is gone", () => {
    const { recommendProvider, settle, update } = setup({ bids: [bid("akash1cheap", 100), bid("akash1next", 200)] });
    settle();

    update({ selections: { web: "akash1cheap/42/1/1" } });
    update({ selections: {}, bids: [bid("akash1cheap", 100, { state: "closed" }), bid("akash1next", 200)] });

    expect(recommendProvider).toHaveBeenLastCalledWith("web", "akash1next/42/1/1");
  });

  it("recommends one provider per placement, each from that placement's own bids", () => {
    const { recommendProvider, settle, update } = setup({
      placements: ["web", "db"],
      bids: [bid("akash1web", 200), bid("akash1db", 100, { gseq: 2 })]
    });
    settle();

    update({ selections: { web: "akash1web/42/1/1" } });

    expect(recommendProvider.mock.calls).toEqual([
      ["web", "akash1web/42/1/1"],
      ["db", "akash1db/42/2/1"]
    ]);
  });

  it("serves a placement that has a bid while an earlier one has none", () => {
    const { recommendProvider, settle } = setup({ placements: ["web", "db"], bids: [bid("akash1db", 100, { gseq: 2 })] });

    settle();

    expect(recommendProvider).toHaveBeenCalledWith("db", "akash1db/42/2/1");
  });

  it("serves a later placement while none of an earlier one's providers answer", () => {
    const { recommendProvider, settle } = setup({
      placements: ["web", "db"],
      bids: [bid("akash1down", 100), bid("akash1db", 100, { gseq: 2 })],
      down: ["akash1down"]
    });

    settle();

    expect(recommendProvider).toHaveBeenCalledExactlyOnceWith("db", "akash1db/42/2/1");
  });

  it("ignores an earlier probe answer for a provider no longer among the candidates", () => {
    const { recommendProvider, settle } = setup({
      regions: ["us-west", "eu-central"],
      bids: [bid("akash1far", 100), bid("akash1near", 200)],
      locations: { akash1far: "ap-south", akash1near: "eu-central" },
      cachedAnswer: "akash1far"
    });

    settle();

    expect(recommendProvider).not.toHaveBeenCalled();
  });

  it("recommends only a bidder located in one of a placement's picked regions", () => {
    const { recommendProvider, settle } = setup({
      regions: ["us-west", "eu-central"],
      bids: [bid("akash1far", 100), bid("akash1near", 200)],
      locations: { akash1far: "ap-south", akash1near: "eu-central" }
    });

    settle();

    expect(recommendProvider).toHaveBeenCalledWith("web", "akash1near/42/1/1");
  });

  it("waits for every bidder's record, so a cheaper one still loading is not missed", () => {
    const { recommendProvider, settle, update } = setup({ bids: [bid("akash1dear", 300), bid("akash1cheap", 100)], isLoadingProviders: true });
    settle();
    expect(recommendProvider).not.toHaveBeenCalled();

    update({ isLoadingProviders: false });

    expect(recommendProvider).toHaveBeenCalledWith("web", "akash1cheap/42/1/1");
  });

  it.each([
    { state: "the deployment is still being created", input: { phase: "creating" as const } },
    { state: "a deploy has failed", input: { deployError: { message: "nope" } } },
    { state: "the user is reviewing", input: { isPaused: true } }
  ])("recommends nothing while $state", ({ input }) => {
    const { recommendProvider, settle } = setup({ bids: [bid("akash1cheap", 100)], ...input });

    settle();

    expect(recommendProvider).not.toHaveBeenCalled();
  });

  it("holds a recommendation that becomes available during the review until the review closes", () => {
    const { recommendProvider, settle, update } = setup({ bids: [bid("akash1cheap", 100)] });
    settle();
    recommendProvider.mockClear();

    update({ isPaused: true, selections: {} });
    expect(recommendProvider).not.toHaveBeenCalled();

    update({ isPaused: false });
    expect(recommendProvider).toHaveBeenCalledWith("web", "akash1cheap/42/1/1");
  });

  function bid(provider: string, price: number, input: { gseq?: number; dseq?: string; state?: "open" | "closed" } = {}) {
    return mock<Bid>({
      bid: {
        state: input.state ?? "open",
        id: { provider, dseq: input.dseq ?? "42", gseq: input.gseq ?? 1, oseq: 1 },
        price: { amount: String(price), denom: "uakt" }
      }
    });
  }

  type SetupInput = {
    bids: Bid[];
    dseq?: string;
    phase?: DeploymentFlowPhase;
    selections?: Record<string, string>;
    deployError?: DeploymentFlow["deployError"];
    placements?: string[];
    regions?: string[];
    locations?: Record<string, string>;
    down?: string[];
    isPaused?: boolean;
    isLoadingProviders?: boolean;
    cachedAnswer?: string;
    reservedProvider?: string;
    isReservationPending?: boolean;
  };

  function setup(input: SetupInput) {
    const recommendProvider = vi.fn();
    const actions = mock<DeploymentFlow["actions"]>({ recommendProvider });
    const placementNames = input.placements ?? ["web"];
    const placements = placementNames.map(name => mock<PlacementType>({ id: name, name, regions: input.regions }));
    let current = input;

    const provider = (owner: string): ApiProviderList => mock<ApiProviderList>({ owner, locationRegion: current.locations?.[owner] ?? "" });
    const useProvidersByAddresses: typeof DEPENDENCIES.useProvidersByAddresses = addresses => ({
      data: current.isLoadingProviders ? [] : addresses.map(provider),
      isLoading: !!current.isLoadingProviders,
      isFetching: !!current.isLoadingProviders
    });
    const useFirstReachableProviders = vi.fn<typeof DEPENDENCIES.useFirstReachableProviders>((requests, options) =>
      requests.map(({ providers }) => {
        if (current.cachedAnswer) return provider(current.cachedAnswer);
        return options?.enabled ? providers.find(candidate => !current.down?.includes(candidate.owner)) ?? null : undefined;
      })
    );
    const dependencies: typeof DEPENDENCIES = {
      useProvidersByAddresses,
      useFirstReachableProviders,
      useReservationDeploy: () =>
        current.reservedProvider ? mock<ReservationDeploy>({ reservation: mock<TeamReservation>({ providerAddress: current.reservedProvider }) }) : null,
      useRequestedReservation: () => (current.isReservationPending ? { id: "r1", isPending: true } : null),
      getPlacementGseq: (_sdl, name) => placementNames.indexOf(name) + 1
    };

    const { result, rerender, unmount } = renderHook(() =>
      useRecommendedProviders(
        {
          flow: {
            phase: current.phase ?? "quoting",
            dseq: current.dseq ?? "42",
            bids: current.bids,
            selections: current.selections ?? {},
            deployError: current.deployError,
            actions
          },
          sdl: "sdl",
          placements,
          isPaused: current.isPaused ?? false
        },
        dependencies
      )
    );

    const advance = (milliseconds: number) => act(() => vi.advanceTimersByTime(milliseconds));

    return {
      result,
      unmount,
      recommendProvider,
      useFirstReachableProviders,
      advance,
      settle: () => advance(RECOMMENDATION_SETTLE_MS),
      update: (next: Partial<SetupInput>) => {
        current = { ...current, ...next };
        rerender();
      }
    };
  }
});
