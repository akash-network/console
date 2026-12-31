import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ProfileGpuModelType, ServiceType } from "@src/types";
import { defaultServiceWithPlacement } from "@src/utils/sdl/data";
import type { DEPENDENCIES } from "./useGpuHourlyPriceEstimate";
import { estimateGpuHourlyPriceUsd, useGpuHourlyPriceEstimate } from "./useGpuHourlyPriceEstimate";

import { renderHook } from "@testing-library/react";

type GpuPrice = Parameters<typeof estimateGpuHourlyPriceUsd>[1][number];

const PRICES = [
  buildGpuPrice({ model: "a100", ram: "40Gi", interface: "PCIe", med: 0.5 }),
  buildGpuPrice({ model: "a100", ram: "80Gi", interface: "SXM4", med: 1.5 }),
  buildGpuPrice({ model: "h100", ram: "80Gi", interface: "SXM5", med: 2.5 }),
  buildGpuPrice({ model: "h200", ram: "141Gi", interface: "SXM5", med: null })
];

describe(useGpuHourlyPriceEstimate.name, () => {
  it("prices the deployment's GPUs from the market list", () => {
    const { result, useQuery } = setup({ services: [buildService({ models: [{ vendor: "nvidia", name: "h100" }] })], prices: PRICES });

    expect(result.current).toBe(2.5);
    expect(useQuery).toHaveBeenCalledWith(undefined, { enabled: true });
  });

  it("reads no prices for a caller with no services to price", () => {
    const { result, useQuery } = setup({ prices: PRICES });

    expect(result.current).toBeUndefined();
    expect(useQuery).toHaveBeenCalledWith(undefined, { enabled: false });
  });

  it("answers nothing until the prices arrive", () => {
    const { result } = setup({ services: [buildService({ models: [{ vendor: "nvidia", name: "h100" }] })] });

    expect(result.current).toBeUndefined();
  });

  function setup(input: { services?: ServiceType[]; prices?: GpuPrice[] }) {
    const useQuery = vi.fn(() => ({ data: input.prices && { models: input.prices } }));
    const useServices = () => mock<ReturnType<typeof DEPENDENCIES.useServices>>({ api: { v1: { listGpuPrices: { useQuery } } } as never });

    return { ...renderHook(() => useGpuHourlyPriceEstimate(input.services, { useServices })), useQuery };
  }
});

describe(estimateGpuHourlyPriceUsd.name, () => {
  it("charges every GPU of every replica of every service", () => {
    const services = [
      buildService({ models: [{ vendor: "nvidia", name: "h100" }], gpu: 2, count: 3 }),
      buildService({ models: [{ vendor: "nvidia", name: "a100", memory: "80Gi" }] })
    ];

    expect(estimateGpuHourlyPriceUsd(services, PRICES)).toBe(16.5);
  });

  it("takes the cheapest of the models a service accepts", () => {
    const service = buildService({
      models: [
        { vendor: "nvidia", name: "h100" },
        { vendor: "nvidia", name: "a100", memory: "80Gi" }
      ]
    });

    expect(estimateGpuHourlyPriceUsd([service], PRICES)).toBe(1.5);
  });

  it.each([
    { case: "memory", model: { vendor: "nvidia", name: "a100", memory: "80Gi" }, price: 1.5 },
    { case: "interface", model: { vendor: "nvidia", name: "a100", interface: "sxm" }, price: 1.5 },
    { case: "name alone", model: { vendor: "nvidia", name: "a100" }, price: 0.5 }
  ])("matches a model by $case", ({ model, price }) => {
    expect(estimateGpuHourlyPriceUsd([buildService({ models: [model] })], PRICES)).toBe(price);
  });

  it.each([
    { case: "any model", models: [{ vendor: "nvidia" }] },
    { case: "a named model or any other", models: [{ vendor: "nvidia", name: "h100" }, { vendor: "nvidia" }] },
    { case: "no models", models: [] },
    { case: "a model nobody has priced", models: [{ vendor: "nvidia", name: "h200" }] },
    {
      case: "an unpriced model the service would accept alongside a priced one",
      models: [
        { vendor: "nvidia", name: "h200" },
        { vendor: "nvidia", name: "h100" }
      ]
    },
    { case: "another vendor's model", models: [{ vendor: "amd", name: "h100" }] },
    { case: "a size the list doesn't have", models: [{ vendor: "nvidia", name: "h100", memory: "40Gi" }] }
  ])("gives no figure for $case", ({ models }) => {
    expect(estimateGpuHourlyPriceUsd([buildService({ models })], PRICES)).toBeUndefined();
  });

  it.each([
    { case: "any size of the model", model: { vendor: "nvidia", name: "a100" }, price: undefined },
    { case: "only the priced size", model: { vendor: "nvidia", name: "a100", memory: "40Gi" }, price: 0.5 }
  ])("gives $price when one size has no market price and the service accepts $case", ({ model, price }) => {
    const prices = [
      buildGpuPrice({ model: "a100", ram: "40Gi", interface: "PCIe", med: 0.5 }),
      buildGpuPrice({ model: "a100", ram: "80Gi", interface: "SXM4", med: null })
    ];

    expect(estimateGpuHourlyPriceUsd([buildService({ models: [model] })], prices)).toBe(price);
  });

  it("gives no figure when only part of the deployment can be priced", () => {
    const services = [buildService({ models: [{ vendor: "nvidia", name: "h100" }] }), buildService({ models: [{ vendor: "nvidia" }] })];

    expect(estimateGpuHourlyPriceUsd(services, PRICES)).toBeUndefined();
  });

  it("ignores services that ask for no GPU", () => {
    const services = [buildService({ models: [{ vendor: "nvidia", name: "h100" }] }), buildService({ hasGpu: false }), buildService({ gpu: 0 })];

    expect(estimateGpuHourlyPriceUsd(services, PRICES)).toBe(2.5);
  });

  it("gives no figure for a deployment with no GPU at all", () => {
    expect(estimateGpuHourlyPriceUsd([buildService({ hasGpu: false })], PRICES)).toBeUndefined();
  });
});

function buildService(input: { models?: ProfileGpuModelType[]; gpu?: number; hasGpu?: boolean; count?: number }) {
  const service = defaultServiceWithPlacement().services[0];

  return {
    ...service,
    count: input.count ?? 1,
    profile: { ...service.profile, hasGpu: input.hasGpu ?? true, gpu: input.gpu ?? 1, gpuModels: input.models }
  };
}

function buildGpuPrice(input: { model: string; ram: string; interface: string; med: number | null }) {
  return mock<GpuPrice>({
    vendor: "nvidia",
    model: input.model,
    ram: input.ram,
    interface: input.interface,
    price: input.med === null ? null : { currency: "USD", min: input.med, max: input.med, avg: input.med, weightedAverage: input.med, med: input.med }
  });
}
