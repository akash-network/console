import { AuditorSelectionMode, CapabilityFlag, VerificationTier } from "@akashnetwork/chain-sdk/private-types/akash.v1";
import { createProxy } from "@akashnetwork/react-query-proxy";
import { keepPreviousData, QueryClient, type QueryObserverBaseResult } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { SKIP_REPORTING_REFUSED_INPUT } from "@src/services/query-error-policy/query-error-policy";
import { AUDITOR } from "@src/utils/deploymentData/v1beta3";
import { setupQuery } from "../../tests/unit/query-client";
import type { KeyedScreeningRequest, ScreenedProvider, ScreenedProvidersResponse, ScreeningRequest } from "./useScreenedProviders";
import {
  buildCatalogScreeningRequest,
  buildPlacementScreeningRequest,
  countNotBiddingProviders,
  hasPlacementVerificationRequirement,
  SCREENING_DEBOUNCE_MS,
  sumAvailableGpus,
  toScreeningRequest,
  unscreenableReasonsOf,
  useCachedNotBiddingProviderCount,
  useCachedPlacementScreening,
  useCachedScreenedProviderCount,
  useHasPlacementWithoutProviders,
  useScreenedProviderCounts,
  useScreenedProviders
} from "./useScreenedProviders";

import { act, waitFor } from "@testing-library/react";
import { buildScreenedProvider } from "@tests/seeders/screenedProvider";
import { stubResolvedTimezone } from "@tests/unit/stubResolvedTimezone";

const HELLO_WORLD_SDL = `---
version: "2.0"
services:
  web:
    image: nginx
    expose:
      - port: 80
        as: 80
        to:
          - global: true
profiles:
  compute:
    web:
      resources:
        cpu:
          units: 0.1
        memory:
          size: 512Mi
        storage:
          size: 1Gi
  placement:
    dcloud:
      pricing:
        web:
          denom: uact
          amount: 1000
deployment:
  web:
    dcloud:
      profile: web
      count: 1
`;

const TWO_PLACEMENT_SDL = `---
version: "2.0"
services:
  web:
    image: nginx
    expose:
      - port: 80
        as: 80
        to:
          - global: true
  api:
    image: nginx
    expose:
      - port: 80
        as: 80
        to:
          - global: true
profiles:
  compute:
    web:
      resources:
        cpu:
          units: 0.1
        memory:
          size: 512Mi
        storage:
          size: 1Gi
  placement:
    west:
      attributes:
        location-region: na-us-west
      pricing:
        web:
          denom: uact
          amount: 1000
    east:
      attributes:
        location-region: eu-west
      pricing:
        web:
          denom: uact
          amount: 1000
deployment:
  web:
    west:
      profile: web
      count: 1
  api:
    east:
      profile: web
      count: 1
`;

const VERIFICATION_SDL = HELLO_WORLD_SDL.replace(
  "      pricing:",
  `      signedBy:
        anyOf:
          - akash1legacy
      verification:
        min_tier: 2
        capabilities:
          - persistent_storage
        auditors:
          - akash1auditor
        auditor_mode: all
        min_auditor_count: 1
      pricing:`
);

describe("useScreenedProviders", () => {
  it("screens the given placement without adding an auditor policy", () => {
    const { useQuery } = setup({ placementName: "dcloud" });

    expect(useQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        requirements: { signedBy: { allOf: [], anyOf: [] }, attributes: [] },
        resources: expect.arrayContaining([expect.objectContaining({ count: 1 })])
      }),
      expect.anything()
    );
  });

  it("leaves a refused screening request out of error reporting", () => {
    const { useQuery } = setup({ placementName: "dcloud" });

    expect(useQuery.mock.lastCall![1]).toEqual(expect.objectContaining({ meta: SKIP_REPORTING_REFUSED_INPUT }));
  });

  it("flags the spec invalid and returns no providers when the SDL can't be screened (no catalog fallback)", () => {
    const { result, useQuery } = setup({ sdl: "foo: [unclosed", placementName: "dcloud" });

    expect(result.current.isInvalid).toBe(true);
    expect(result.current.providers).toEqual([]);
    expect(useQuery.mock.lastCall![1]).toEqual(expect.objectContaining({ enabled: false }));
  });

  it("does not flag a valid spec invalid", () => {
    const { result } = setup({ placementName: "dcloud" });

    expect(result.current.isInvalid).toBe(false);
  });

  it("returns the screened providers from the query result", () => {
    const providers = [buildScreenedProvider()];
    const { result } = setup({ placementName: "dcloud", providers });

    expect(result.current.providers).toEqual(providers);
  });

  it("returns every screened provider when a single region is picked, since the spec already screens by it", () => {
    const providers = [buildScreenedProvider({ location: "eu-west" }), buildScreenedProvider({ location: null })];
    const { result } = setup({ placementName: "dcloud", providers, regions: ["eu-west"] });

    expect(result.current.providers).toEqual(providers);
  });

  it("keeps only the providers located in one of several picked regions", () => {
    const west = buildScreenedProvider({ location: "eu-west" });
    const usWest = buildScreenedProvider({ location: "na-us-west" });
    const providers = [west, buildScreenedProvider({ location: "eu-central" }), usWest, buildScreenedProvider({ location: null })];
    const { result } = setup({ placementName: "dcloud", providers, regions: ["eu-west", "na-us-west"] });

    expect(result.current.providers).toEqual([west, usWest]);
  });

  it("follows the picked regions as they change", () => {
    const west = buildScreenedProvider({ location: "eu-west" });
    const central = buildScreenedProvider({ location: "eu-central" });
    const { result, rerender } = setup({ placementName: "dcloud", providers: [west, central], regions: ["eu-west", "na-us-west"] });

    rerender({ regions: ["eu-central", "na-us-west"] });

    expect(result.current.providers).toEqual([central]);
  });

  it("reports a refresh while it re-screens with the previous providers still shown", () => {
    const { result } = setup({ placementName: "dcloud", isFetching: true, isPlaceholderData: true });

    expect(result.current.isRefreshing).toBe(true);
  });

  it.each([
    ["the first screening", { isFetching: true, isPlaceholderData: false }],
    ["a settled screening", { isFetching: false, isPlaceholderData: false }]
  ])("reports no refresh for %s", (_, state) => {
    const { result } = setup({ placementName: "dcloud", ...state });

    expect(result.current.isRefreshing).toBe(false);
  });

  it("returns structured verification exclusions from the query result", () => {
    const exclusion = {
      owner: "akash1excluded",
      firstFailure: { code: "snapshot_stale" as const },
      failures: [{ code: "snapshot_stale" as const }],
      summary: {
        bestStatusValidTier: VerificationTier.verification_tier_verified,
        tierGateTier: VerificationTier.verification_tier_verified,
        capabilities: [],
        validAttestationCount: 1,
        validAuditors: ["akash1auditor"],
        snapshotState: "stale" as const,
        observedHeight: "123"
      }
    };
    const { result } = setup({ placementName: "dcloud", exclusions: [exclusion] });

    expect(result.current.exclusions).toHaveLength(1);
    expect(result.current.exclusions[0].owner).toBe("akash1excluded");
    expect(result.current.exclusions[0].firstFailure.code).toBe("snapshot_stale");
  });

  it("requests the previous data as a placeholder so the list refines in place instead of blanking", () => {
    const { useQuery } = setup({ placementName: "dcloud" });

    expect(useQuery).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ placeholderData: keepPreviousData }));
  });

  it("screens the first spec immediately, without waiting for the debounce", () => {
    const { useQuery } = setup({ placementName: "dcloud" });

    expect(useQuery).toHaveBeenCalledTimes(1);
    expect(lastRequest(useQuery).resources.length).toBeGreaterThan(0);
  });

  it("enables the screening query by default", () => {
    const { useQuery } = setup({ placementName: "dcloud" });

    expect(useQuery.mock.lastCall![1]).toEqual(expect.objectContaining({ enabled: true }));
  });

  it("disables the screening query when not enabled (locked)", () => {
    const { useQuery } = setup({ placementName: "dcloud", enabled: false });

    expect(useQuery.mock.lastCall![1]).toEqual(expect.objectContaining({ enabled: false }));
  });

  it("paces input changes so rapid edits do not change the screening request until they settle", () => {
    vi.useFakeTimers();
    try {
      const { useQuery, rerender } = setup({ sdl: sdlForRegion("old"), placementName: "dcloud" });
      expect(regionOf(lastRequest(useQuery))).toBe("old");

      rerender({ sdl: sdlForRegion("new") });
      expect(regionOf(lastRequest(useQuery))).toBe("old");

      act(() => vi.advanceTimersByTime(SCREENING_DEBOUNCE_MS));

      expect(regionOf(lastRequest(useQuery))).toBe("new");
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a spec fixed mid-edit as loading rather than invalid until the edit is screened", () => {
    vi.useFakeTimers();
    try {
      const { result, rerender } = setup({
        sdl: "foo: [unclosed",
        placementName: "dcloud",
        providers: [buildScreenedProvider()],
        isError: true,
        isFetching: true,
        isPlaceholderData: true
      });

      rerender({ sdl: HELLO_WORLD_SDL });

      expect(result.current).toEqual(expect.objectContaining({ isInvalid: false, isLoading: true, isError: false, isRefreshing: false, providers: [] }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns the screened providers once a fixed spec settles", () => {
    vi.useFakeTimers();
    try {
      const providers = [buildScreenedProvider()];
      const { result, rerender } = setup({ sdl: "foo: [unclosed", placementName: "dcloud", providers });

      rerender({ sdl: HELLO_WORLD_SDL });
      act(() => vi.advanceTimersByTime(SCREENING_DEBOUNCE_MS));

      expect(result.current).toEqual(expect.objectContaining({ isInvalid: false, isLoading: false, providers }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the previous providers until an edit that breaks the spec settles", () => {
    vi.useFakeTimers();
    try {
      const providers = [buildScreenedProvider()];
      const { result, rerender } = setup({ placementName: "dcloud", providers });

      rerender({ sdl: "foo: [unclosed" });
      expect(result.current).toEqual(expect.objectContaining({ isInvalid: false, providers }));

      act(() => vi.advanceTimersByTime(SCREENING_DEBOUNCE_MS));

      expect(result.current).toEqual(expect.objectContaining({ isInvalid: true, providers: [] }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a failed screening of a valid spec", () => {
    const { result } = setup({ placementName: "dcloud", isError: true });

    expect(result.current.isError).toBe(true);
  });

  it("returns no providers before the first screening answers", () => {
    const { result } = setup({ placementName: "dcloud", hasNoData: true });

    expect(result.current.providers).toEqual([]);
  });

  function setup(input: {
    placementName: string;
    sdl?: string;
    regions?: string[];
    providers?: ScreenedProvider[];
    exclusions?: ScreenedProvidersResponse["exclusions"];
    enabled?: boolean;
    isFetching?: boolean;
    isPlaceholderData?: boolean;
    isError?: boolean;
    hasNoData?: boolean;
  }) {
    const useQuery = vi.fn().mockReturnValue(
      mock<QueryObserverBaseResult<ScreenedProvidersResponse>>({
        data: input.hasNoData ? undefined : { providers: input.providers ?? [], exclusions: input.exclusions },
        isLoading: false,
        isError: input.isError ?? false,
        isFetching: input.isFetching ?? false,
        isPlaceholderData: input.isPlaceholderData ?? false
      })
    );
    const api = { v1: { screenProviders: { useQuery } } } as unknown as ReturnType<
      NonNullable<NonNullable<NonNullable<Parameters<typeof setupQuery>[1]>["services"]>["api"]>
    >;

    const current = { sdl: input.sdl ?? HELLO_WORLD_SDL, placementName: input.placementName, regions: input.regions, enabled: input.enabled };
    const view = setupQuery(() => useScreenedProviders({ ...current }), { services: { api: () => api } });

    function rerender(next: { sdl?: string; regions?: string[] }) {
      if (next.sdl !== undefined) current.sdl = next.sdl;
      if (next.regions !== undefined) current.regions = next.regions;
      view.rerender();
    }

    return { result: view.result, useQuery, rerender };
  }
});

const SMALL_PRESET_SDL_NO_IMAGE = `---
version: "2.0"
services:
  web:
    image: ""
    expose:
      - port: 80
        as: 80
        to:
          - global: true
profiles:
  compute:
    web:
      resources:
        cpu:
          units: 1
        memory:
          size: 2Gi
        storage:
          size: 10Gi
  placement:
    dcloud:
      pricing:
        web:
          denom: uact
          amount: 1000
deployment:
  web:
    dcloud:
      profile: web
      count: 1
`;

describe("hasPlacementVerificationRequirement", () => {
  it("detects verification only for the requested placement", () => {
    expect(hasPlacementVerificationRequirement(VERIFICATION_SDL, "dcloud")).toBe(true);
    expect(hasPlacementVerificationRequirement(VERIFICATION_SDL, "missing")).toBe(false);
    expect(hasPlacementVerificationRequirement(HELLO_WORLD_SDL, "dcloud")).toBe(false);
    expect(hasPlacementVerificationRequirement("foo: [unclosed", "dcloud")).toBe(false);
  });
});

describe("buildPlacementScreeningRequest", () => {
  it("builds a request from the matching placement without adding signedBy", () => {
    const request = buildPlacementScreeningRequest(HELLO_WORLD_SDL, "dcloud");

    expect(request).toMatchObject({ requirements: { signedBy: { allOf: [], anyOf: [] } } });
    expect(request?.resources[0].resource.cpu.units.val).toBeTruthy();
  });

  it("preserves signedBy and verification as independent placement policies", () => {
    const request = buildPlacementScreeningRequest(VERIFICATION_SDL, "dcloud");

    expect(request?.requirements).toEqual({
      signedBy: { allOf: [], anyOf: ["akash1legacy"] },
      attributes: [],
      verification: {
        minTier: VerificationTier.verification_tier_verified,
        requiredCapabilities: [CapabilityFlag.capability_persistent_storage],
        requiredAuditors: ["akash1auditor"],
        auditorMode: AuditorSelectionMode.auditor_selection_mode_all,
        minAuditorCount: 1
      }
    });
  });

  it.each([
    [1, VerificationTier.verification_tier_identified],
    [3, VerificationTier.verification_tier_established],
    [4, VerificationTier.verification_tier_trusted]
  ])("screens tier %i with any named auditor and multiple capabilities", (tier, expectedTier) => {
    const sdl = VERIFICATION_SDL.replace("min_tier: 2", "min_tier: " + tier)
      .replace("auditor_mode: all", "auditor_mode: any")
      .replace("- persistent_storage", "- bare_metal\n          - confidential_computing\n          - tee_hardware_attestation");
    const request = buildPlacementScreeningRequest(sdl, "dcloud");
    expect(request?.requirements.verification).toEqual({
      minTier: expectedTier,
      requiredCapabilities: [
        CapabilityFlag.capability_bare_metal,
        CapabilityFlag.capability_confidential_computing,
        CapabilityFlag.capability_tee_hardware_attestation
      ],
      requiredAuditors: ["akash1auditor"],
      auditorMode: AuditorSelectionMode.auditor_selection_mode_any,
      minAuditorCount: 1
    });
  });

  it("substitutes a placeholder image so an image-less spec still screens its own resources", () => {
    const request = buildPlacementScreeningRequest(SMALL_PRESET_SDL_NO_IMAGE, "dcloud");

    expect(request).not.toBeNull();
    expect(request?.resources[0].resource.cpu.units.val).toBe("1000");
  });

  it("returns null when the placement is not in the SDL", () => {
    expect(buildPlacementScreeningRequest(HELLO_WORLD_SDL, "missing")).toBeNull();
  });

  it("returns null when the SDL is invalid", () => {
    expect(buildPlacementScreeningRequest("foo: [unclosed", "dcloud")).toBeNull();
  });
});

describe("buildCatalogScreeningRequest", () => {
  it("requests the full audited catalog with no attributes when no region is given (any region)", () => {
    expect(buildCatalogScreeningRequest()).toEqual({
      requirements: { signedBy: { allOf: [AUDITOR] }, attributes: [] },
      resources: []
    });
  });

  it("adds the region as a location-region attribute constraint", () => {
    expect(buildCatalogScreeningRequest("na-ca-central")).toEqual({
      requirements: { signedBy: { allOf: [AUDITOR] }, attributes: [{ key: "location-region", value: "na-ca-central" }] },
      resources: []
    });
  });
});

describe(toScreeningRequest.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("adds the client's timezone to the placement's screening request", () => {
    stubResolvedTimezone("America/Vancouver");

    expect(toScreeningRequest(HELLO_WORLD_SDL, "dcloud")).toEqual({
      ...buildPlacementScreeningRequest(HELLO_WORLD_SDL, "dcloud"),
      timezone: "America/Vancouver"
    });
  });

  it("screens in UTC when the browser resolves no timezone", () => {
    stubResolvedTimezone(undefined);

    expect(toScreeningRequest(HELLO_WORLD_SDL, "dcloud")).toEqual({
      ...buildPlacementScreeningRequest(HELLO_WORLD_SDL, "dcloud"),
      timezone: "UTC"
    });
  });

  it("returns null when the SDL can't be screened", () => {
    expect(toScreeningRequest("foo: [unclosed", "dcloud")).toBeNull();
  });
});

describe(useScreenedProviderCounts.name, () => {
  it("counts the providers each request screens to", async () => {
    const { result } = setup({ requests: [keyed("a", "west"), keyed("b", "east")], providersByRegion: { west: 2, east: 0 } });

    await waitFor(() =>
      expect(result.current.counts).toEqual([
        { count: 2, gpuCount: 4, notBiddingCount: 0, isStale: false, isLoading: false },
        { count: 0, gpuCount: 0, notBiddingCount: 0, isStale: false, isLoading: false }
      ])
    );
  });

  it("counts only the providers located in one of several picked regions", async () => {
    const { result } = setup({
      requests: [
        { ...keyed("a", "west"), regions: ["eu-west", "na-us-west"] },
        { ...keyed("b", "west"), regions: ["eu-west"] }
      ],
      providersByRegion: { west: 4 },
      providerLocations: ["eu-west", "eu-central", "na-us-west", null]
    });

    await waitFor(() =>
      expect(result.current.counts).toEqual([
        { count: 2, gpuCount: 4, notBiddingCount: 0, isStale: false, isLoading: false },
        { count: 4, gpuCount: 8, notBiddingCount: 0, isStale: false, isLoading: false }
      ])
    );
  });

  it("never sends a null request and counts it as unknown", async () => {
    const { result, screenProviders } = setup({ requests: [{ key: "a", request: null }, keyed("b", "west")], providersByRegion: { west: 1 } });

    await waitFor(() => expect(result.current.counts[1].count).toBe(1));
    expect(result.current.counts[0]).toEqual({ count: null, gpuCount: null, isLoading: false });
    expect(screenProviders).toHaveBeenCalledTimes(1);
  });

  it("reports a request as loading until it is screened", () => {
    const { result } = setup({ requests: [keyed("a", "west")], providersByRegion: {}, pendingRegions: ["west"] });

    expect(result.current.counts).toEqual([{ count: null, gpuCount: null, isStale: false, isLoading: true }]);
  });

  it("keeps a key's last count, marked stale, while its changed request is screened", async () => {
    const { result, rerender } = setup({ requests: [keyed("a", "west")], providersByRegion: { west: 2 }, pendingRegions: ["east"] });
    await waitFor(() => expect(result.current.counts[0].count).toBe(2));

    rerender([keyed("a", "east")]);

    await waitFor(() => expect(result.current.counts).toEqual([{ count: 2, gpuCount: 4, notBiddingCount: 0, isStale: true, isLoading: true }]));
  });

  it("keeps a key's last count marked stale after its changed request fails", async () => {
    const { result, rerender } = setup({ requests: [keyed("a", "west")], providersByRegion: { west: 2 }, failingRegions: ["east"] });
    await waitFor(() => expect(result.current.counts[0].count).toBe(2));

    rerender([keyed("a", "east")]);

    await waitFor(() => expect(result.current.counts).toEqual([{ count: 2, gpuCount: 4, notBiddingCount: 0, isStale: true, isLoading: false }]));
  });

  it("counts a key's changed request as current once it is screened", async () => {
    const { result, rerender } = setup({ requests: [keyed("a", "west")], providersByRegion: { west: 2, east: 1 } });
    await waitFor(() => expect(result.current.counts[0].count).toBe(2));

    rerender([keyed("a", "east")]);

    await waitFor(() => expect(result.current.counts).toEqual([{ count: 1, gpuCount: 2, notBiddingCount: 0, isStale: false, isLoading: false }]));
  });

  it("gives a new key no count until its request is screened", async () => {
    const { result, rerender } = setup({ requests: [keyed("a", "west")], providersByRegion: { west: 2 }, pendingRegions: ["east"] });
    await waitFor(() => expect(result.current.counts[0].count).toBe(2));

    rerender([keyed("b", "east")]);

    await waitFor(() => expect(result.current.counts).toEqual([{ count: null, gpuCount: null, isStale: false, isLoading: true }]));
  });

  it("forgets the count of a request that can no longer be screened", async () => {
    const { result, rerender } = setup({ requests: [keyed("a", "west")], providersByRegion: { west: 2 } });
    await waitFor(() => expect(result.current.counts[0].count).toBe(2));

    rerender([{ key: "a", request: null }]);

    expect(result.current.counts).toEqual([{ count: null, gpuCount: null, isLoading: false }]);
  });

  it("counts the providers flagged for not bidding on the requested gpu", async () => {
    const { result } = setup({ requests: [keyed("a", "west")], providersByRegion: { west: 3 }, notBiddingProviders: 2 });

    await waitFor(() => expect(result.current.counts).toEqual([{ count: 3, gpuCount: 6, notBiddingCount: 2, isStale: false, isLoading: false }]));
  });

  it("counts no free gpus while a provider comes from a screening api that predates them", async () => {
    const { result } = setup({ requests: [keyed("a", "west")], providersByRegion: { west: 2 }, withoutGpuCounts: true });

    await waitFor(() => expect(result.current.counts).toEqual([{ count: 2, gpuCount: null, notBiddingCount: 0, isStale: false, isLoading: false }]));
  });

  it("reuses the screening the provider count already ran for the same spec", async () => {
    const { result, screenProviders } = setup({
      requests: [keyed("a", "west")],
      providersByRegion: { west: 3 },
      alongsideHeadline: sdlForRegion("west")
    });

    await waitFor(() => expect(result.current.counts[0].count).toBe(3));
    expect(result.current.headline.providers).toHaveLength(3);
    expect(screenProviders).toHaveBeenCalledTimes(1);
  });

  it("leaves refused screening requests out of error reporting", () => {
    const { queryClient } = setup({ requests: [keyed("a", "west"), keyed("b", "east")], providersByRegion: { west: 1, east: 1 } });

    const reportingPolicies = new Set(
      queryClient
        .getQueryCache()
        .getAll()
        .map(query => query.meta)
    );

    expect([...reportingPolicies]).toEqual([SKIP_REPORTING_REFUSED_INPUT]);
  });

  function setup(input: {
    requests: KeyedScreeningRequest[];
    providersByRegion: Record<string, number>;
    pendingRegions?: string[];
    failingRegions?: string[];
    alongsideHeadline?: string;
    providerLocations?: (string | null)[];
    withoutGpuCounts?: boolean;
    notBiddingProviders?: number;
  }) {
    const screenProviders = vi.fn(async (request: ScreeningRequest): Promise<ScreenedProvidersResponse> => {
      const region = (request.requirements?.attributes ?? []).find(attribute => attribute.key === "location-region")!.value;
      if (input.pendingRegions?.includes(region)) return new Promise(() => {});
      if (input.failingRegions?.includes(region)) throw new Error("screening unavailable");
      return {
        providers: Array.from({ length: input.providersByRegion[region] }, (_, index) => {
          const provider = buildScreenedProvider({
            availableGpus: 2,
            ...(input.providerLocations ? { location: input.providerLocations[index] } : {}),
            ...(input.notBiddingProviders === undefined ? {} : { isNotBidding: index < input.notBiddingProviders })
          });
          if (!input.withoutGpuCounts) return provider;
          const { availableGpus: _uncounted, ...fromOlderApi } = provider;
          return fromOlderApi as ScreenedProvider;
        })
      };
    });
    const api = createProxy({ v1: { screenProviders } }) as unknown as ReturnType<
      NonNullable<NonNullable<NonNullable<Parameters<typeof setupQuery>[1]>["services"]>["api"]>
    >;

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false } } });

    const current = { requests: input.requests };
    const view = setupQuery(
      () => ({
        counts: useScreenedProviderCounts(current.requests),
        headline: useScreenedProviders({
          sdl: input.alongsideHeadline ?? HELLO_WORLD_SDL,
          placementName: "dcloud",
          enabled: input.alongsideHeadline !== undefined
        })
      }),
      { services: { api: () => api, queryClient: () => queryClient } }
    );

    function rerender(requests: KeyedScreeningRequest[]) {
      current.requests = requests;
      view.rerender();
    }

    return { result: view.result, screenProviders, rerender, queryClient };
  }

  function keyed(key: string, region: string): KeyedScreeningRequest {
    return { key, request: toScreeningRequest(sdlForRegion(region), "dcloud") };
  }
});

describe(sumAvailableGpus.name, () => {
  it("adds up the free gpus of every provider", () => {
    expect(sumAvailableGpus([buildScreenedProvider({ availableGpus: 3 }), buildScreenedProvider({ availableGpus: 11 })])).toBe(14);
  });

  it("counts no free gpus without providers", () => {
    expect(sumAvailableGpus([])).toBe(0);
  });

  it("knows no total while any provider comes from a screening api that predates the count", () => {
    const { availableGpus: _uncounted, ...fromOlderApi } = buildScreenedProvider();

    expect(sumAvailableGpus([buildScreenedProvider({ availableGpus: 3 }), fromOlderApi as ScreenedProvider])).toBeNull();
  });
});

describe(countNotBiddingProviders.name, () => {
  it("counts the providers flagged for not bidding", () => {
    expect(countNotBiddingProviders([buildScreenedProvider({ isNotBidding: true }), buildScreenedProvider({ isNotBidding: false })])).toBe(1);
  });

  it("counts none from a screening api that predates the flag", () => {
    expect(countNotBiddingProviders([buildScreenedProvider(), buildScreenedProvider()])).toBe(0);
  });
});

describe(useCachedNotBiddingProviderCount.name, () => {
  it("adds up the flagged providers screening already found for every placement", async () => {
    const screenProviders = vi.fn(
      async (): Promise<ScreenedProvidersResponse> => ({
        providers: [buildScreenedProvider({ isNotBidding: true }), buildScreenedProvider({ isNotBidding: false })]
      })
    );
    const api = createProxy({ v1: { screenProviders } }) as unknown as ReturnType<
      NonNullable<NonNullable<NonNullable<Parameters<typeof setupQuery>[1]>["services"]>["api"]>
    >;
    const { result } = setupQuery(
      () => {
        const west = useScreenedProviders({ sdl: TWO_PLACEMENT_SDL, placementName: "west" });
        const east = useScreenedProviders({ sdl: TWO_PLACEMENT_SDL, placementName: "east" });
        return { countNotBiddingProviders: useCachedNotBiddingProviderCount(), isScreened: !west.isLoading && !east.isLoading };
      },
      { services: { api: () => api } }
    );

    await waitFor(() => expect(result.current.isScreened).toBe(true));

    expect(result.current.countNotBiddingProviders(TWO_PLACEMENT_SDL, [{ name: "west" }, { name: "east" }])).toBe(2);
  });
});

describe(useCachedPlacementScreening.name, () => {
  it("reports what screening found for each placement, in its picked regions", async () => {
    const { result, readFor } = setup({
      screenedPlacements: ["west", "east"],
      providersByRegion: { "na-us-west": 2, "eu-west": 0 },
      notBidding: [true, false]
    });

    await waitFor(() => expect(result.current.isScreened).toBe(true));

    expect(readFor([{ name: "west" }, { name: "east" }])).toEqual([
      { placement: "west", status: "screened", providersAbleToBid: 2, notBidding: 1 },
      { placement: "east", status: "screened", providersAbleToBid: 0, notBidding: 0 }
    ]);
    expect(readFor([{ name: "west", regions: ["eu-west", "us-east"] }])).toEqual([
      { placement: "west", status: "screened", providersAbleToBid: 0, notBidding: 0 }
    ]);
  });

  it("reports a placement whose screening failed", async () => {
    const { result, readFor } = setup({ screenedPlacements: ["west", "east"], providersByRegion: { "na-us-west": 1 }, failingRegion: "eu-west" });

    await waitFor(() => expect(result.current.isScreened).toBe(true));

    expect(readFor([{ name: "east" }])).toEqual([{ placement: "east", status: "failed" }]);
  });

  it("reports a placement not screened yet as screening", async () => {
    const { result, readFor } = setup({ screenedPlacements: ["west"], providersByRegion: { "na-us-west": 1 } });

    await waitFor(() => expect(result.current.isScreened).toBe(true));

    expect(readFor([{ name: "east" }])).toEqual([{ placement: "east", status: "screening" }]);
  });

  it("explains a placement the spec cannot screen", async () => {
    const { result, readFor } = setup({ screenedPlacements: ["west"], providersByRegion: { "na-us-west": 1 } });

    await waitFor(() => expect(result.current.isScreened).toBe(true));

    expect(readFor([{ name: "north" }])).toEqual([{ placement: "north", status: "not_screenable", reasons: ["The SDL has no placement named north."] }]);
  });

  function setup(input: {
    screenedPlacements: Array<"west" | "east">;
    providersByRegion: Record<string, number>;
    notBidding?: boolean[];
    failingRegion?: string;
  }) {
    const screenProviders = vi.fn(async (request: ScreeningRequest): Promise<ScreenedProvidersResponse> => {
      const region = (request.requirements?.attributes ?? []).find(attribute => attribute.key === "location-region")!.value;
      if (region === input.failingRegion) throw new Error("screening failed");
      return {
        providers: Array.from({ length: input.providersByRegion[region] ?? 0 }, (_, index) =>
          buildScreenedProvider({ location: region, isNotBidding: input.notBidding?.[index] ?? false })
        )
      };
    });
    const api = createProxy({ v1: { screenProviders } }) as unknown as ReturnType<
      NonNullable<NonNullable<NonNullable<Parameters<typeof setupQuery>[1]>["services"]>["api"]>
    >;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const view = setupQuery(
      () => {
        const west = useScreenedProviders({ sdl: TWO_PLACEMENT_SDL, placementName: "west", enabled: input.screenedPlacements.includes("west") });
        const east = useScreenedProviders({ sdl: TWO_PLACEMENT_SDL, placementName: "east", enabled: input.screenedPlacements.includes("east") });
        const screened = input.screenedPlacements.map(name => (name === "west" ? west : east));
        return { readPlacementScreening: useCachedPlacementScreening(), isScreened: screened.every(placement => !placement.isLoading) };
      },
      { services: { api: () => api, queryClient: () => queryClient } }
    );

    function readFor(placements: Array<{ name: string; regions?: readonly string[] }>) {
      return view.result.current.readPlacementScreening(TWO_PLACEMENT_SDL, placements);
    }

    return { result: view.result, readFor };
  }
});

describe(unscreenableReasonsOf.name, () => {
  it("has no reason for a placement the SDL declares", () => {
    expect(unscreenableReasonsOf(HELLO_WORLD_SDL, "dcloud")).toEqual([]);
  });

  it("names the SDL errors that keep it from being screened", () => {
    const reasons = unscreenableReasonsOf(HELLO_WORLD_SDL.replace("units: 0.1", "units: lots"), "dcloud");

    expect(reasons.length).toBeGreaterThan(0);
    expect(reasons.join("\n")).toContain("/profiles/compute/web/resources/cpu/units");
  });

  it("says when the SDL does not parse", () => {
    expect(unscreenableReasonsOf("services: [", "dcloud")).toEqual(["The SDL could not be read."]);
  });
});

describe(useCachedScreenedProviderCount.name, () => {
  it("adds up what screening already found for every placement", async () => {
    const { result, countFor } = setup({ screenedPlacements: ["west", "east"], providersByRegion: { "na-us-west": 2, "eu-west": 3 } });

    await waitFor(() => expect(result.current.isScreened).toBe(true));

    expect(countFor([{ name: "west" }, { name: "east" }])).toBe(5);
  });

  it("counts only the providers located in one of a placement's picked regions", async () => {
    const { result, countFor } = setup({
      screenedPlacements: ["west"],
      providersByRegion: { "na-us-west": 3 },
      providerLocations: ["eu-west", "na-us-west", null]
    });

    await waitFor(() => expect(result.current.isScreened).toBe(true));

    expect(countFor([{ name: "west", regions: ["eu-west", "na-us-west"] }])).toBe(2);
  });

  it("knows no total while any placement is still unscreened", async () => {
    const { result, countFor } = setup({ screenedPlacements: ["west"], providersByRegion: { "na-us-west": 2 } });

    await waitFor(() => expect(result.current.isScreened).toBe(true));

    expect(countFor([{ name: "west" }, { name: "east" }])).toBeUndefined();
  });

  it("knows no total for a placement the spec does not declare", async () => {
    const { result, countFor } = setup({ screenedPlacements: ["west"], providersByRegion: { "na-us-west": 2 } });

    await waitFor(() => expect(result.current.isScreened).toBe(true));

    expect(countFor([{ name: "west" }, { name: "north" }])).toBeUndefined();
  });

  it("never screens again to count", async () => {
    const { result, countFor, screenProviders } = setup({ screenedPlacements: ["west", "east"], providersByRegion: { "na-us-west": 1, "eu-west": 1 } });
    await waitFor(() => expect(result.current.isScreened).toBe(true));

    countFor([{ name: "west" }, { name: "east" }]);

    expect(screenProviders).toHaveBeenCalledTimes(2);
  });

  function setup(input: { screenedPlacements: Array<"west" | "east">; providersByRegion: Record<string, number>; providerLocations?: (string | null)[] }) {
    const screenProviders = vi.fn(async (request: ScreeningRequest): Promise<ScreenedProvidersResponse> => {
      const region = (request.requirements?.attributes ?? []).find(attribute => attribute.key === "location-region")!.value;
      return {
        providers: Array.from({ length: input.providersByRegion[region] }, (_, index) =>
          buildScreenedProvider(input.providerLocations ? { location: input.providerLocations[index] } : {})
        )
      };
    });
    const api = createProxy({ v1: { screenProviders } }) as unknown as ReturnType<
      NonNullable<NonNullable<NonNullable<Parameters<typeof setupQuery>[1]>["services"]>["api"]>
    >;

    const view = setupQuery(
      () => {
        const west = useScreenedProviders({ sdl: TWO_PLACEMENT_SDL, placementName: "west", enabled: input.screenedPlacements.includes("west") });
        const east = useScreenedProviders({ sdl: TWO_PLACEMENT_SDL, placementName: "east", enabled: input.screenedPlacements.includes("east") });
        const screened = input.screenedPlacements.map(name => (name === "west" ? west : east));
        return { countScreenedProviders: useCachedScreenedProviderCount(), isScreened: screened.every(placement => !placement.isLoading) };
      },
      { services: { api: () => api } }
    );

    function countFor(placements: Array<{ name: string; regions?: readonly string[] }>) {
      return view.result.current.countScreenedProviders(TWO_PLACEMENT_SDL, placements);
    }

    return { result: view.result, countFor, screenProviders };
  }
});

describe(useHasPlacementWithoutProviders.name, () => {
  it("is true once a placement's spec has screened to no provider", async () => {
    const { result } = setup({ screenedPlacements: ["west", "east"], providersByRegion: { "na-us-west": 2, "eu-west": 0 } });

    await waitFor(() => expect(result.current.isScreened).toBe(true));

    expect(result.current.hasPlacementWithoutProviders).toBe(true);
  });

  it("is false while every placement has a provider", async () => {
    const { result } = setup({ screenedPlacements: ["west", "east"], providersByRegion: { "na-us-west": 2, "eu-west": 1 } });

    await waitFor(() => expect(result.current.isScreened).toBe(true));

    expect(result.current.hasPlacementWithoutProviders).toBe(false);
  });

  it("is false while a placement has not been screened yet", async () => {
    const { result } = setup({ screenedPlacements: ["west"], providersByRegion: { "na-us-west": 2, "eu-west": 0 } });

    await waitFor(() => expect(result.current.isScreened).toBe(true));

    expect(result.current.hasPlacementWithoutProviders).toBe(false);
  });

  it("is true when none of the screened providers sits in a placement's picked regions", async () => {
    const { result } = setup({
      screenedPlacements: ["west", "east"],
      providersByRegion: { "na-us-west": 2, "eu-west": 1 },
      providerLocations: ["na-us-west", "na-us-west"],
      placements: [{ name: "west", regions: ["eu-central", "eu-west"] }, { name: "east" }]
    });

    await waitFor(() => expect(result.current.isScreened).toBe(true));

    expect(result.current.hasPlacementWithoutProviders).toBe(true);
  });

  it("is false for a placement the spec does not declare", async () => {
    const { result } = setup({ screenedPlacements: ["west"], providersByRegion: { "na-us-west": 2 }, placements: [{ name: "west" }, { name: "north" }] });

    await waitFor(() => expect(result.current.isScreened).toBe(true));

    expect(result.current.hasPlacementWithoutProviders).toBe(false);
  });

  it("never screens on its own", async () => {
    const { result, screenProviders } = setup({ screenedPlacements: ["west"], providersByRegion: { "na-us-west": 0, "eu-west": 0 } });

    await waitFor(() => expect(result.current.isScreened).toBe(true));

    expect(screenProviders).toHaveBeenCalledTimes(1);
  });

  function setup(input: {
    screenedPlacements: Array<"west" | "east">;
    providersByRegion: Record<string, number>;
    providerLocations?: (string | null)[];
    placements?: Array<{ name: string; regions?: readonly string[] }>;
  }) {
    const screenProviders = vi.fn(async (request: ScreeningRequest): Promise<ScreenedProvidersResponse> => {
      const region = (request.requirements?.attributes ?? []).find(attribute => attribute.key === "location-region")!.value;
      return {
        providers: Array.from({ length: input.providersByRegion[region] }, (_, index) =>
          buildScreenedProvider(input.providerLocations ? { location: input.providerLocations[index] } : {})
        )
      };
    });
    const api = createProxy({ v1: { screenProviders } }) as unknown as ReturnType<
      NonNullable<NonNullable<NonNullable<Parameters<typeof setupQuery>[1]>["services"]>["api"]>
    >;
    const placements = input.placements ?? [{ name: "west" }, { name: "east" }];

    const view = setupQuery(
      () => {
        const west = useScreenedProviders({ sdl: TWO_PLACEMENT_SDL, placementName: "west", enabled: input.screenedPlacements.includes("west") });
        const east = useScreenedProviders({ sdl: TWO_PLACEMENT_SDL, placementName: "east", enabled: input.screenedPlacements.includes("east") });
        const screened = input.screenedPlacements.map(name => (name === "west" ? west : east));
        return {
          hasPlacementWithoutProviders: useHasPlacementWithoutProviders(TWO_PLACEMENT_SDL, placements),
          isScreened: screened.every(placement => !placement.isLoading)
        };
      },
      { services: { api: () => api } }
    );

    return { result: view.result, screenProviders };
  }
});

describe("useScreenedProviders — newest result wins", () => {
  it("never lets a slow response for a superseded spec overwrite the current providers", async () => {
    const newProvider = buildScreenedProvider({ hostUri: "https://new.example:8443" });
    const oldProvider = buildScreenedProvider({ hostUri: "https://old.example:8443" });
    const { result, screenForRegion, rerender } = setup();

    await waitFor(() => expect(screenForRegion("old")).toBeDefined());

    rerender("new");
    await waitFor(() => expect(screenForRegion("new")).toBeDefined());

    act(() => screenForRegion("new")!({ providers: [newProvider] }));
    await waitFor(() => expect(result.current.providers).toEqual([newProvider]));

    act(() => screenForRegion("old")!({ providers: [oldProvider] }));
    await waitFor(() => expect(screenForRegion("old")).toBeDefined());

    expect(result.current.providers).toEqual([newProvider]);
  });

  function setup() {
    const resolvers = new Map<string, (response: ScreenedProvidersResponse) => void>();
    const screenProviders = vi.fn(
      (request: { requirements: { attributes: Array<{ key: string; value: string }> } }) =>
        new Promise<ScreenedProvidersResponse>(resolve => {
          const region = request.requirements.attributes.find(attribute => attribute.key === "location-region")!.value;
          resolvers.set(region, resolve);
        })
    );
    const api = createProxy({ v1: { screenProviders } }) as unknown as ReturnType<
      NonNullable<NonNullable<NonNullable<Parameters<typeof setupQuery>[1]>["services"]>["api"]>
    >;

    const current = { region: "old" };
    const view = setupQuery(() => useScreenedProviders({ sdl: sdlForRegion(current.region), placementName: "dcloud" }), {
      services: { api: () => api }
    });

    return {
      result: view.result,
      rerender(region: string) {
        current.region = region;
        view.rerender();
      },
      screenForRegion: (region: string) => resolvers.get(region)
    };
  }
});

describe("useScreenedProviders — until screened", () => {
  it("screens a spec that has no result yet", async () => {
    const providers = [buildScreenedProvider()];
    const { result, screenProviders } = setup({ providers });

    await waitFor(() => expect(result.current.providers).toEqual(providers));
    expect(screenProviders).toHaveBeenCalledTimes(1);
  });

  it("keeps the result of a screened spec instead of screening it again", async () => {
    const providers = [buildScreenedProvider()];
    const { result, screenProviders, queryClient } = setup({ providers });
    await waitFor(() => expect(result.current.providers).toEqual(providers));

    await act(() => queryClient.invalidateQueries());

    expect(screenProviders).toHaveBeenCalledTimes(1);
    expect(result.current.providers).toEqual(providers);
  });

  it("does not screen a spec that cannot be screened", async () => {
    const { result, screenProviders } = setup({ providers: [], sdl: "foo: [unclosed" });

    await waitFor(() => expect(result.current.isInvalid).toBe(true));
    expect(screenProviders).not.toHaveBeenCalled();
  });

  function setup(input: { providers: ScreenedProvider[]; sdl?: string }) {
    const screenProviders = vi.fn(async (): Promise<ScreenedProvidersResponse> => ({ providers: input.providers }));
    const api = createProxy({ v1: { screenProviders } }) as unknown as ReturnType<
      NonNullable<NonNullable<NonNullable<Parameters<typeof setupQuery>[1]>["services"]>["api"]>
    >;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = setupQuery(() => useScreenedProviders({ sdl: input.sdl ?? HELLO_WORLD_SDL, placementName: "dcloud", enabled: "until-screened" }), {
      services: { api: () => api, queryClient: () => queryClient }
    });

    return { result: view.result, screenProviders, queryClient };
  }
});

/** The request object handed to react-query on the most recent render. */
function lastRequest(useQuery: ReturnType<typeof vi.fn>) {
  return useQuery.mock.lastCall![0] as { resources: unknown[]; requirements: { attributes: Array<{ key: string; value: string }> } };
}

/** The region encoded on a screening request (from the spec's `location-region` attribute), or undefined when unset. */
function regionOf(request: ReturnType<typeof lastRequest>): string | undefined {
  return request.requirements.attributes.find(attribute => attribute.key === "location-region")?.value;
}

/** A valid single-service SDL pinned to `region` via the placement's `location-region` attribute, so its screening request carries that region. */
function sdlForRegion(region: string): string {
  return `---
version: "2.0"
services:
  web:
    image: nginx
    expose:
      - port: 80
        as: 80
        to:
          - global: true
profiles:
  compute:
    web:
      resources:
        cpu:
          units: 0.1
        memory:
          size: 512Mi
        storage:
          size: 1Gi
  placement:
    dcloud:
      attributes:
        location-region: ${region}
      pricing:
        web:
          denom: uact
          amount: 1000
deployment:
  web:
    dcloud:
      profile: web
      count: 1
`;
}
