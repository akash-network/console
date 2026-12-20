import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { GpuConfig } from "@src/gpu/config/env.config";
import type { GpuRepository } from "@src/gpu/repositories/gpu.repository";
import type {
  InventoryGpuNode,
  ProviderInventoryCapacityHttpService
} from "@src/provider/services/provider-inventory-capacity-http/provider-inventory-capacity-http.service";
import { ProviderInventoryGpuNodesService } from "./provider-inventory-gpu-nodes.service";

import { createInventoryGpuDevice, createInventoryGpuNode } from "@test/seeders/provider-inventory-capacity.seeder";

describe(ProviderInventoryGpuNodesService.name, () => {
  describe("getGpuList", () => {
    it("asks provider inventory for the audited providers' nodes and filters them like the chain query", async () => {
      const h100 = createInventoryGpuNode({ gpus: [createInventoryGpuDevice({ vendor: "nvidia", name: "h100" })] });
      const a100 = createInventoryGpuNode({ gpus: [createInventoryGpuDevice({ vendor: "nvidia", name: "a100" })] });
      const { service, capacityHttpService } = setup({ nodes: [h100, a100] });

      const rows = await service.getGpuList({ signedByAnyOf: ["akash1auditor"], model: "a100" });

      expect(rows.map(row => [row.hostUri, row.modelName])).toEqual([[a100.hostUri, "a100"]]);
      expect(capacityHttpService.findGpuNodes).toHaveBeenCalledExactlyOnceWith({ signedByAnyOf: ["akash1auditor"], graceMinutes: 180 });
    });
  });

  describe("getGpusForPricing", () => {
    it("groups the nodes by model under the newest owner the chain lists for each host", async () => {
      const device = createInventoryGpuDevice({ vendor: "nvidia", name: "h100", interface: "sxm5", memorySize: "80Gi" });
      const { service, gpuRepository, capacityHttpService } = setup({
        graceMinutes: 90,
        nodes: [
          createInventoryGpuNode({ owner: "akash1older", hostUri: "https://a", gpuAllocatable: 4, gpuAllocated: 1, gpus: [device] }),
          createInventoryGpuNode({ owner: "akash1older", hostUri: "https://a", gpuAllocatable: 4, gpuAllocated: 0, gpus: [device] }),
          createInventoryGpuNode({ owner: "akash1b", hostUri: "https://b", gpuAllocatable: 2, gpuAllocated: 2, gpus: [device] })
        ],
        newestOwnerByHostUri: new Map([["https://a", "akash1newer"]])
      });

      const gpus = await service.getGpusForPricing();

      expect(gpus).toEqual([
        {
          vendor: "nvidia",
          model: "h100",
          ram: "80Gi",
          interface: "sxm5",
          allocatable: 10,
          allocated: 3,
          providers: [
            { owner: "akash1newer", hostUri: "https://a", allocatable: 8, allocated: 1 },
            { owner: "akash1b", hostUri: "https://b", allocatable: 2, allocated: 2 }
          ],
          availableProviders: [{ owner: "akash1newer", hostUri: "https://a", allocatable: 8, allocated: 1 }]
        }
      ]);
      expect(gpuRepository.findNewestOwnerByHostUri).toHaveBeenCalledExactlyOnceWith(["https://a", "https://b"]);
      expect(capacityHttpService.findGpuNodes).toHaveBeenCalledExactlyOnceWith({ graceMinutes: 90 });
    });
  });

  function setup(input: { nodes: InventoryGpuNode[]; newestOwnerByHostUri?: Map<string, string>; graceMinutes?: number }) {
    const capacityHttpService = mock<ProviderInventoryCapacityHttpService>();
    capacityHttpService.findGpuNodes.mockResolvedValue(input.nodes);
    const gpuRepository = mock<GpuRepository>();
    gpuRepository.findNewestOwnerByHostUri.mockResolvedValue(input.newestOwnerByHostUri ?? new Map());

    const gpuConfig = mock<GpuConfig>({ PROVIDER_UPTIME_GRACE_PERIOD_MINUTES: input.graceMinutes ?? 180 });

    return { service: new ProviderInventoryGpuNodesService(capacityHttpService, gpuRepository, gpuConfig), capacityHttpService, gpuRepository };
  }
});
