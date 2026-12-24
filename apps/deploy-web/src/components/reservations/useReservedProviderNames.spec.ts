import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ApiProviderList } from "@src/types/provider";
import type { DEPENDENCIES } from "./useReservedProviderNames";
import { useReservedProviderNames } from "./useReservedProviderNames";

import { renderHook } from "@testing-library/react";

describe(useReservedProviderNames.name, () => {
  it("names a reserved provider by its host and hands back its list entry", () => {
    const provider = mock<ApiProviderList>({ owner: "akash1p", name: null, hostUri: "https://provider.dallas.example:8443" });
    const { result } = setup({ addresses: ["akash1p"], providers: [provider] });

    expect(result.current.name("akash1p")).toBe("provider.dallas.example");
    expect(result.current.provider("akash1p")).toBe(provider);
  });

  it("names a provider the list doesn't know by its address", () => {
    const { result } = setup({ addresses: ["akash1unknown"], providers: [] });

    expect(result.current.name("akash1unknown")).toBe("akash1unknown");
    expect(result.current.provider("akash1unknown")).toBeUndefined();
  });

  it("asks the provider list only when there is a provider to name", () => {
    expect(setup({ addresses: [], providers: [] }).useProvidersByAddresses).toHaveBeenCalledWith([], { enabled: false });
    expect(setup({ addresses: ["akash1p"], providers: [] }).useProvidersByAddresses).toHaveBeenCalledWith(["akash1p"], { enabled: true });
  });

  function setup(input: { addresses: string[]; providers: ApiProviderList[] }) {
    const useProvidersByAddresses = vi.fn(() => ({ data: input.providers, isLoading: false, isFetching: false }));
    const dependencies = { useProvidersByAddresses } as unknown as typeof DEPENDENCIES;
    const rendered = renderHook(() => useReservedProviderNames(input.addresses, dependencies));
    return { ...rendered, useProvidersByAddresses };
  }
});
