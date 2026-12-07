import { mock } from "@akashnetwork/dev-config/test/mock";
import { afterEach, describe, expect, it, vi } from "bun:test";

import type { ApiProviderList, ApiProviderLocation } from "@src/types/provider";
import type { DEPENDENCIES } from "./ProvidersGlobe";
import { ProvidersGlobe } from "./ProvidersGlobe";

import { render } from "@testing-library/react";
import { ComponentMock } from "@tests/unit/mocks";

type ProviderLocationsResult = ReturnType<typeof DEPENDENCIES.useProviderLocations>;

describe(ProvidersGlobe.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders a marker for every located provider when none is focused", () => {
    const Globe = vi.fn(ComponentMock);
    setup({
      providers: [
        createProvider({ owner: "p1", name: "Provider One", ipLat: "10", ipLon: "20" }),
        createProvider({ owner: "p2", name: "Provider Two", ipLat: "30", ipLon: "40" })
      ],
      dependencies: { Globe }
    });

    expect(Globe.mock.calls[0][0].markers).toEqual([
      { id: "p1", label: "Provider One", lat: 10, lng: 20 },
      { id: "p2", label: "Provider Two", lat: 30, lng: 40 }
    ]);
  });

  it("skips providers with non-finite coordinates", () => {
    const Globe = vi.fn(ComponentMock);
    setup({
      providers: [
        createProvider({ owner: "p1", name: "Bad", ipLat: "not-a-number", ipLon: "20" }),
        createProvider({ owner: "p2", name: "Good", ipLat: "5", ipLon: "6" })
      ],
      dependencies: { Globe }
    });

    expect(Globe.mock.calls[0][0].markers).toEqual([{ id: "p2", label: "Good", lat: 5, lng: 6 }]);
  });

  it("narrows to the focused provider and focuses the globe on it", () => {
    const Globe = vi.fn(ComponentMock);
    setup({
      focusedProviderAddress: "p2",
      providers: [
        createProvider({ owner: "p1", name: "Provider One", ipLat: "10", ipLon: "20" }),
        createProvider({ owner: "p2", name: "Provider Two", ipLat: "30", ipLon: "40" })
      ],
      dependencies: { Globe }
    });

    const props = Globe.mock.calls[0][0];
    expect(props.markers).toEqual([{ id: "p2", label: "Provider Two", lat: 30, lng: 40 }]);
    expect(props.focusedMarker).toEqual({ lat: 30, lng: 40 });
  });

  it("renders no markers and no focus before providers have loaded", () => {
    const Globe = vi.fn(ComponentMock);
    setup({ providers: undefined, dependencies: { Globe } });

    const props = Globe.mock.calls[0][0];
    expect(props.markers).toEqual([]);
    expect(props.focusedMarker).toBeNull();
  });

  it("narrows to a focused provider the locations leave out once its own lookup finds it", () => {
    const Globe = vi.fn(ComponentMock);
    setup({
      focusedProviderAddress: "p2",
      providers: [createProvider({ owner: "p1", name: "Provider One", ipLat: "10", ipLon: "20" })],
      lookedUpProviders: [mock<ApiProviderList>({ owner: "p2", name: "Provider Two", hostUri: "https://p2", ipLat: "30", ipLon: "40" })],
      dependencies: { Globe }
    });

    const props = Globe.mock.calls[0][0];
    expect(props.markers).toEqual([{ id: "p2", label: "Provider Two", lat: 30, lng: 40 }]);
    expect(props.focusedMarker).toEqual({ lat: 30, lng: 40 });
  });

  it("shows the focused provider before the locations load", () => {
    const Globe = vi.fn(ComponentMock);
    setup({
      focusedProviderAddress: "p2",
      providers: undefined,
      lookedUpProviders: [mock<ApiProviderList>({ owner: "p2", name: "Provider Two", hostUri: "https://p2", ipLat: "30", ipLon: "40" })],
      dependencies: { Globe }
    });

    expect(Globe.mock.calls[0][0].markers).toEqual([{ id: "p2", label: "Provider Two", lat: 30, lng: 40 }]);
  });

  it("keeps every located provider and focuses none when neither the locations nor the lookup know the focused address", () => {
    const Globe = vi.fn(ComponentMock);
    setup({
      focusedProviderAddress: "missing",
      providers: [createProvider({ owner: "p1", name: "Provider One", ipLat: "10", ipLon: "20" })],
      lookedUpProviders: [mock<ApiProviderList>({ owner: "other", ipLat: "30", ipLon: "40" })],
      dependencies: { Globe }
    });

    const props = Globe.mock.calls[0][0];
    expect(props.markers).toEqual([{ id: "p1", label: "Provider One", lat: 10, lng: 20 }]);
    expect(props.focusedMarker).toBeNull();
  });

  it("looks up the focused provider by its address", () => {
    const { useProvidersByAddresses } = setup({ focusedProviderAddress: "p2" });

    expect(useProvidersByAddresses).toHaveBeenLastCalledWith(["p2"]);
  });

  it("looks no provider up while none is focused", () => {
    const { useProvidersByAddresses } = setup({ focusedProviderAddress: null });

    expect(useProvidersByAddresses).toHaveBeenLastCalledWith([]);
  });

  it("uses the provider hostUri as the marker label when the name is null", () => {
    const Globe = vi.fn(ComponentMock);
    setup({
      providers: [createProvider({ owner: "p1", name: null, hostUri: "https://provider.example", ipLat: "1", ipLon: "2" })],
      dependencies: { Globe }
    });

    expect(Globe.mock.calls[0][0].markers).toEqual([{ id: "p1", label: "https://provider.example", lat: 1, lng: 2 }]);
  });

  describe("cobe options", () => {
    it("brightens the map and holds the glow at the card level under the dark theme", () => {
      const Globe = vi.fn(ComponentMock);
      setup({ theme: "dark", dependencies: { Globe } });

      expect(Globe.mock.calls[0][0].cobeOptions).toMatchObject({ mapBrightness: 8, glowColor: [0.09, 0.09, 0.09] });
    });

    it("uses the light map brightness and glow under the light theme", () => {
      const Globe = vi.fn(ComponentMock);
      setup({ theme: "light", dependencies: { Globe } });

      expect(Globe.mock.calls[0][0].cobeOptions).toMatchObject({ mapBrightness: 1, glowColor: [1, 1, 1] });
    });

    it("treats any non-dark theme as light", () => {
      const Globe = vi.fn(ComponentMock);
      setup({ theme: "system", dependencies: { Globe } });

      expect(Globe.mock.calls[0][0].cobeOptions).toMatchObject({ mapBrightness: 1, glowColor: [1, 1, 1] });
    });
  });

  function createProvider(overrides: Partial<ApiProviderLocation>): ApiProviderLocation {
    return mock<ApiProviderLocation>({
      owner: "owner",
      name: "Provider",
      hostUri: "https://provider",
      ipLat: "0",
      ipLon: "0",
      ...overrides
    });
  }

  function setup(input: {
    focusedProviderAddress?: string | null;
    providers?: ApiProviderLocation[];
    lookedUpProviders?: ApiProviderList[];
    theme?: string;
    dependencies?: Partial<typeof DEPENDENCIES>;
  }) {
    const useProviderLocations: typeof DEPENDENCIES.useProviderLocations = () =>
      mock<ProviderLocationsResult>({ data: "providers" in input ? input.providers : [] }) as ProviderLocationsResult;
    const lookedUpProviders = input.lookedUpProviders ?? [];
    const useProvidersByAddresses = vi.fn((_addresses: readonly string[]) => ({ data: lookedUpProviders, isLoading: false, isFetching: false }));
    const useTheme: typeof DEPENDENCIES.useTheme = () => input.theme ?? "light";

    const view = render(
      <ProvidersGlobe
        focusedProviderAddress={input.focusedProviderAddress}
        dependencies={{ useProviderLocations, useProvidersByAddresses, useTheme, Globe: vi.fn(ComponentMock), ...input.dependencies }}
      />
    );

    return { ...view, useProvidersByAddresses };
  }
});
