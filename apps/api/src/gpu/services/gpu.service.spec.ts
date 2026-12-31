import type { HttpClient } from "@akashnetwork/http-sdk";
import type { LoggerService } from "@akashnetwork/logging";
import type { AxiosResponse } from "axios";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { cacheEngine } from "@src/caching/helpers";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import type { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { ProviderInventoryDelegationService } from "@src/provider/services/provider-inventory-delegation/provider-inventory-delegation.service";
import type { ProviderInventoryGraphDataService } from "@src/provider/services/provider-inventory-graph-data/provider-inventory-graph-data.service";
import type { ProviderConfigGpusType } from "@src/types/gpu";
import type { GpuRepository } from "../repositories/gpu.repository";
import { GpuFormattingService } from "./gpu-formatting/gpu-formatting.service";
import type { ProviderInventoryGpuNodesService } from "./provider-inventory-gpu-nodes/provider-inventory-gpu-nodes.service";
import { GPU_BREAKDOWN_CACHE_ENTRIES, GpuService } from "./gpu.service";

type GpuNode = Awaited<ReturnType<GpuRepository["getGpuList"]>>[number];

describe(GpuService.name, () => {
  describe("getGpuList", () => {
    it("lists a vendor named like a built-in object property as any other vendor", async () => {
      const { service, gpuRepository } = setup();
      gpuRepository.getGpuList.mockResolvedValue([
        createGpuNode({ vendor: "constructor", modelName: "a100" }),
        createGpuNode({ vendor: "__proto__", modelName: "h100" }),
        createGpuNode({ vendor: "nvidia", modelName: "rtx4090" })
      ]);

      const { gpus } = await service.getGpuList();

      expect(Object.entries(gpus.details)).toEqual([
        ["constructor", [{ model: "a100", ram: "80Gi", interface: "PCIe", allocatable: 8, allocated: 2 }]],
        ["__proto__", [{ model: "h100", ram: "80Gi", interface: "PCIe", allocatable: 8, allocated: 2 }]],
        ["nvidia", [{ model: "rtx4090", ram: "80Gi", interface: "PCIe", allocatable: 8, allocated: 2 }]]
      ]);
    });

    it("reads the gpu nodes from the chain database without asking provider inventory while the flag is off", async () => {
      const { service, gpuRepository, providerInventoryGpuNodesService, featureFlagsService } = setup();
      gpuRepository.getGpuList.mockResolvedValue([createGpuNode({ allocatable: 4, allocated: 1 })]);

      const { gpus } = await service.getGpuList({ vendor: "nvidia" });

      expect(gpus.total).toEqual({ allocatable: 4, allocated: 1 });
      expect(gpuRepository.getGpuList).toHaveBeenCalledWith({ vendor: "nvidia" });
      expect(featureFlagsService.isEnabled).toHaveBeenCalledWith(FeatureFlags.PROVIDER_INVENTORY_GPUS);
      expect(providerInventoryGpuNodesService.getGpuList).not.toHaveBeenCalled();
    });

    it("groups provider inventory's gpu nodes the same way while the flag is on", async () => {
      const { service, gpuRepository, providerInventoryGpuNodesService } = setup({ isProviderInventoryGpusEnabled: true });
      providerInventoryGpuNodesService.getGpuList.mockResolvedValue([
        createGpuNode({ modelName: "h100", allocatable: 8, allocated: 2 }),
        createGpuNode({ modelName: "h100", allocatable: 4, allocated: 4 }),
        createGpuNode({ modelName: "a100", allocatable: 2, allocated: 0 })
      ]);

      const result = await service.getGpuList({ providerAddress: "akash1owner", model: "h100" });

      expect(result).toEqual({
        gpus: {
          total: { allocatable: 14, allocated: 6 },
          details: {
            nvidia: [
              { model: "a100", ram: "80Gi", interface: "PCIe", allocatable: 2, allocated: 0 },
              { model: "h100", ram: "80Gi", interface: "PCIe", allocatable: 12, allocated: 6 }
            ]
          }
        }
      });
      expect(providerInventoryGpuNodesService.getGpuList).toHaveBeenCalledWith({ providerAddress: "akash1owner", model: "h100" });
      expect(gpuRepository.getGpuList).not.toHaveBeenCalled();
    });

    it("falls back to the chain database and logs the route when provider inventory fails", async () => {
      const { service, gpuRepository, providerInventoryGpuNodesService, logger } = setup({ isProviderInventoryGpusEnabled: true });
      const error = new Error("Provider inventory returned 500");
      providerInventoryGpuNodesService.getGpuList.mockRejectedValue(error);
      gpuRepository.getGpuList.mockResolvedValue([createGpuNode({ allocatable: 4, allocated: 1 })]);

      const { gpus } = await service.getGpuList();

      expect(gpus.total).toEqual({ allocatable: 4, allocated: 1 });
      expect(logger.warn).toHaveBeenCalledWith({ event: "PROVIDER_INVENTORY_DELEGATION_FAILED", route: "/v1/gpu", error });
    });

    function createGpuNode(overrides: Partial<GpuNode>): GpuNode {
      return {
        hostUri: "https://provider.example.com:8443",
        name: "node-1",
        allocatable: 8,
        allocated: 2,
        modelId: "2330",
        vendor: "nvidia",
        modelName: "h100",
        interface: "PCIe",
        memorySize: "80Gi",
        ...overrides
      };
    }
  });

  describe("findOfferedGpuModels", () => {
    it("lists each model an online provider has once, in lower case, busy or not, across every provider", async () => {
      const { service, gpuRepository } = setup();
      gpuRepository.getGpuList.mockResolvedValue([
        aGpuNode({ vendor: "NVIDIA", modelName: "H100", allocated: 8 }),
        aGpuNode({ vendor: "nvidia", modelName: "h100" }),
        aGpuNode({ vendor: "amd", modelName: "mi300x" })
      ]);

      expect(await service.findOfferedGpuModels()).toEqual([
        { vendor: "nvidia", model: "h100" },
        { vendor: "amd", model: "mi300x" }
      ]);
      expect(gpuRepository.getGpuList).toHaveBeenCalledWith({});
    });

    it("skips a node whose gpu has no vendor or model", async () => {
      const { service, gpuRepository } = setup();
      gpuRepository.getGpuList.mockResolvedValue([aGpuNode({ vendor: "" }), aGpuNode({ modelName: "" })]);

      expect(await service.findOfferedGpuModels()).toEqual([]);
    });

    it("serves a repeated lookup from cache", async () => {
      const { service, gpuRepository } = setup();
      gpuRepository.getGpuList.mockResolvedValue([aGpuNode({})]);

      await service.findOfferedGpuModels();
      await service.findOfferedGpuModels();

      expect(gpuRepository.getGpuList).toHaveBeenCalledTimes(1);
    });

    it("lists the models of provider inventory's gpu nodes while the flag is on", async () => {
      const { service, gpuRepository, providerInventoryGpuNodesService } = setup({ isProviderInventoryGpusEnabled: true });
      providerInventoryGpuNodesService.getGpuList.mockResolvedValue([
        aGpuNode({ vendor: "NVIDIA", modelName: "H200" }),
        aGpuNode({ vendor: "nvidia", modelName: "h200" })
      ]);

      expect(await service.findOfferedGpuModels()).toEqual([{ vendor: "nvidia", model: "h200" }]);
      expect(providerInventoryGpuNodesService.getGpuList).toHaveBeenCalledWith({});
      expect(gpuRepository.getGpuList).not.toHaveBeenCalled();
    });

    it("falls back to the chain database without caching its answer as provider inventory's", async () => {
      const { service, gpuRepository, providerInventoryGpuNodesService, logger } = setup({ isProviderInventoryGpusEnabled: true });
      const error = new Error("Provider inventory timed out");
      providerInventoryGpuNodesService.getGpuList.mockRejectedValueOnce(error).mockResolvedValue([aGpuNode({ vendor: "amd", modelName: "mi300x" })]);
      gpuRepository.getGpuList.mockResolvedValue([aGpuNode({ vendor: "nvidia", modelName: "h100" })]);

      expect(await service.findOfferedGpuModels()).toEqual([{ vendor: "nvidia", model: "h100" }]);
      expect(await service.findOfferedGpuModels()).toEqual([{ vendor: "amd", model: "mi300x" }]);
      expect(logger.warn).toHaveBeenCalledExactlyOnceWith({ event: "PROVIDER_INVENTORY_DELEGATION_FAILED", route: "record-unmet-gpu-screening", error });
    });

    it("serves a repeated provider inventory lookup from cache", async () => {
      const { service, providerInventoryGpuNodesService } = setup({ isProviderInventoryGpusEnabled: true });
      providerInventoryGpuNodesService.getGpuList.mockResolvedValue([aGpuNode({})]);

      await service.findOfferedGpuModels();
      await service.findOfferedGpuModels();

      expect(providerInventoryGpuNodesService.getGpuList).toHaveBeenCalledTimes(1);
    });

    function aGpuNode(overrides: Partial<GpuNode>): GpuNode {
      return {
        hostUri: "https://provider.example.com:8443",
        name: "node-1",
        allocatable: 8,
        allocated: 2,
        modelId: "2330",
        vendor: "nvidia",
        modelName: "h100",
        interface: "PCIe",
        memorySize: "80Gi",
        ...overrides
      };
    }
  });

  describe("getGpuModels", () => {
    it("fetches the provider-config catalog and returns the formatted vendor list", async () => {
      const { service, httpClient } = setup({
        catalog: { "10de": { name: "nvidia", devices: { d1: { name: "rtx4090", memory_size: "24Gi", interface: "PCIe" } } } }
      });

      const [vendor] = await service.getGpuModels();

      expect(httpClient.get).toHaveBeenCalledWith("/gpus.json");
      expect(vendor).toMatchObject({ name: "nvidia", displayName: "NVIDIA" });
      expect(vendor.models[0]).toMatchObject({ name: "rtx4090", displayName: "RTX 4090" });
    });

    it("fetches the catalog once across repeated calls", async () => {
      const { service, httpClient } = setup();

      await service.getGpuModels();
      await service.getGpuModels();

      expect(httpClient.get).toHaveBeenCalledTimes(1);
    });

    it("keeps its own fetch rather than reading the catalog cache the resolver uses", async () => {
      const { service, httpClient } = setup();

      await service.getGpuModelCatalog();
      await service.getGpuModels();

      expect(httpClient.get).toHaveBeenCalledTimes(2);
    });
  });

  describe("getGpuBreakdown", () => {
    const window = { startDate: "2024-01-01", endDate: "2024-01-31" };

    it("serves a repeated query from cache", async () => {
      const { service, gpuRepository } = setup();
      gpuRepository.getGpuBreakdown.mockResolvedValue([]);

      await service.getGpuBreakdown({ ...window, vendor: "nvidia" });
      await service.getGpuBreakdown({ ...window, vendor: "nvidia" });

      expect(gpuRepository.getGpuBreakdown).toHaveBeenCalledTimes(1);
    });

    it("keeps the first breakdown cached while the cache holds no more than its entry limit", async () => {
      const { service, gpuRepository } = setup();
      gpuRepository.getGpuBreakdown.mockResolvedValue([]);
      const models = Array.from({ length: GPU_BREAKDOWN_CACHE_ENTRIES }, (_, index) => `model-${index}`);

      for (const model of models) await service.getGpuBreakdown({ ...window, model });
      await service.getGpuBreakdown({ ...window, model: models[0] });

      expect(gpuRepository.getGpuBreakdown).toHaveBeenCalledTimes(GPU_BREAKDOWN_CACHE_ENTRIES);
    });

    it("evicts the oldest breakdown once more distinct queries than the entry limit are cached", async () => {
      const { service, gpuRepository } = setup();
      gpuRepository.getGpuBreakdown.mockResolvedValue([]);
      const models = Array.from({ length: GPU_BREAKDOWN_CACHE_ENTRIES + 1 }, (_, index) => `model-${index}`);

      for (const model of models) await service.getGpuBreakdown({ ...window, model });
      await service.getGpuBreakdown({ ...window, model: models[0] });

      expect(gpuRepository.getGpuBreakdown).toHaveBeenCalledTimes(GPU_BREAKDOWN_CACHE_ENTRIES + 2);
    });

    it("distinguishes filter values that contain '#' characters", async () => {
      const { service, gpuRepository } = setup();
      gpuRepository.getGpuBreakdown.mockResolvedValue([]);

      await service.getGpuBreakdown({ ...window, vendor: "a", model: "b#c" });
      await service.getGpuBreakdown({ ...window, vendor: "a#b", model: "c" });

      expect(gpuRepository.getGpuBreakdown).toHaveBeenCalledTimes(2);
    });

    it("fetches fresh results when the filters differ", async () => {
      const { service, gpuRepository } = setup();
      gpuRepository.getGpuBreakdown.mockResolvedValue([]);

      await service.getGpuBreakdown({ ...window });
      await service.getGpuBreakdown({ ...window, vendor: "nvidia" });
      await service.getGpuBreakdown({ ...window, model: "nvidia" });

      expect(gpuRepository.getGpuBreakdown).toHaveBeenCalledTimes(3);
    });

    it("fetches fresh results when the date range differs", async () => {
      const { service, gpuRepository } = setup();
      gpuRepository.getGpuBreakdown.mockResolvedValue([]);

      await service.getGpuBreakdown({ ...window, vendor: "nvidia" });
      await service.getGpuBreakdown({ startDate: "2024-02-01", endDate: "2024-02-29", vendor: "nvidia" });

      expect(gpuRepository.getGpuBreakdown).toHaveBeenCalledTimes(2);
    });

    it("reads the breakdown from the chain database while the provider inventory flag is off", async () => {
      const { service, gpuRepository, providerInventoryGraphDataService } = setup();
      gpuRepository.getGpuBreakdown.mockResolvedValue([aBreakdownRow({ model: "h100" })]);

      expect(await service.getGpuBreakdown(window)).toEqual([aBreakdownRow({ model: "h100" })]);
      expect(providerInventoryGraphDataService.getGpuBreakdown).not.toHaveBeenCalled();
    });

    it("reads the breakdown from provider inventory while the flag is on", async () => {
      const { service, gpuRepository, providerInventoryGraphDataService, featureFlagsService } = setup({ isProviderInventoryBreakdownEnabled: true });
      providerInventoryGraphDataService.getGpuBreakdown.mockResolvedValue([aBreakdownRow({ model: "a100" })]);

      expect(await service.getGpuBreakdown({ ...window, vendor: "nvidia" })).toEqual([aBreakdownRow({ model: "a100" })]);
      expect(providerInventoryGraphDataService.getGpuBreakdown).toHaveBeenCalledWith({ ...window, vendor: "nvidia" });
      expect(featureFlagsService.isEnabled).toHaveBeenCalledWith(FeatureFlags.PROVIDER_INVENTORY_GPU_BREAKDOWN);
      expect(gpuRepository.getGpuBreakdown).not.toHaveBeenCalled();
    });

    it("falls back to the chain database and logs the route when provider inventory fails", async () => {
      const { service, gpuRepository, providerInventoryGraphDataService, logger } = setup({ isProviderInventoryBreakdownEnabled: true });
      const error = new Error("Provider inventory returned 500");
      providerInventoryGraphDataService.getGpuBreakdown.mockRejectedValue(error);
      gpuRepository.getGpuBreakdown.mockResolvedValue([aBreakdownRow({ model: "h100" })]);

      expect(await service.getGpuBreakdown(window)).toEqual([aBreakdownRow({ model: "h100" })]);
      expect(logger.warn).toHaveBeenCalledWith({ event: "PROVIDER_INVENTORY_DELEGATION_FAILED", route: "/v1/gpu-breakdown", error });
    });

    function aBreakdownRow(overrides: { model: string }) {
      return {
        date: new Date("2024-01-01T00:00:00.000Z"),
        vendor: "nvidia",
        model: overrides.model,
        providerCount: 1,
        nodeCount: 2,
        totalGpus: 8,
        leasedGpus: 4,
        gpuUtilization: 50
      };
    }
  });

  function setup(input?: { catalog?: ProviderConfigGpusType; isProviderInventoryBreakdownEnabled?: boolean; isProviderInventoryGpusEnabled?: boolean }) {
    cacheEngine.clearAllKeyInCache();
    const httpClient = mock<HttpClient>();
    const response = mock<AxiosResponse<ProviderConfigGpusType>>();
    response.data = input?.catalog ?? {};
    httpClient.get.mockResolvedValue(response);

    const gpuRepository = mock<GpuRepository>();
    const providerInventoryGraphDataService = mock<ProviderInventoryGraphDataService>();
    const featureFlagsService = mock<FeatureFlagsService>();
    featureFlagsService.isEnabled.mockImplementation(
      flag =>
        (flag === FeatureFlags.PROVIDER_INVENTORY_GPU_BREAKDOWN && !!input?.isProviderInventoryBreakdownEnabled) ||
        (flag === FeatureFlags.PROVIDER_INVENTORY_GPUS && !!input?.isProviderInventoryGpusEnabled)
    );
    const providerInventoryGpuNodesService = mock<ProviderInventoryGpuNodesService>();
    const logger = mock<LoggerService>();
    const service = new GpuService(
      gpuRepository,
      new GpuFormattingService(),
      httpClient,
      providerInventoryGraphDataService,
      new ProviderInventoryDelegationService(featureFlagsService, () => logger),
      providerInventoryGpuNodesService
    );
    return { service, httpClient, gpuRepository, providerInventoryGraphDataService, providerInventoryGpuNodesService, featureFlagsService, logger };
  }
});
