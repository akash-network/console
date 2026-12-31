import { describe, expect, it } from "vitest";

import { fromInventoryGpuNodes, type GpuPricingRow, groupGpusForPricing, toGpuPricingRows } from "./gpu-node-rows";

import { createInventoryGpuDevice, createInventoryGpuNode } from "@test/seeders/provider-inventory-capacity.seeder";

describe("gpu node rows", () => {
  describe(fromInventoryGpuNodes.name, () => {
    it("maps each node to a row of its first device with the allocation as reported", () => {
      const h100 = createInventoryGpuDevice({ vendor: "nvidia", name: "h100", modelId: "2330", interface: "sxm5", memorySize: "80Gi" });
      const node = createInventoryGpuNode({
        hostUri: "https://p1:8443",
        name: "node1",
        gpuAllocatable: 4,
        gpuAllocated: 6,
        gpus: [h100, createInventoryGpuDevice()]
      });

      expect(fromInventoryGpuNodes([node], {})).toEqual([
        {
          hostUri: "https://p1:8443",
          name: "node1",
          allocatable: 4,
          allocated: 6,
          modelId: "2330",
          vendor: "nvidia",
          modelName: "h100",
          interface: "sxm5",
          memorySize: "80Gi"
        }
      ]);
    });

    it("reports a node without devices with null device fields when no device filter is given", () => {
      const node = createInventoryGpuNode({ hostUri: "https://p1:8443", name: "node1", gpuAllocatable: 2, gpuAllocated: 1, gpus: [] });

      expect(fromInventoryGpuNodes([node], { providerHostUri: "https://p1:8443" })).toEqual([
        {
          hostUri: "https://p1:8443",
          name: "node1",
          allocatable: 2,
          allocated: 1,
          modelId: null,
          vendor: null,
          modelName: null,
          interface: null,
          memorySize: null
        }
      ]);
    });

    it.each([{ vendor: "nvidia" }, { model: "h100" }, { memorySize: "80Gi" }])("leaves out a node without devices when filtering by %o", filter => {
      expect(fromInventoryGpuNodes([createInventoryGpuNode({ gpus: [] })], filter)).toEqual([]);
    });

    it("picks the first device matching every device filter", () => {
      const pcie = createInventoryGpuDevice({ vendor: "nvidia", name: "h100", interface: "pcie", memorySize: "80Gi" });
      const otherModel = createInventoryGpuDevice({ vendor: "nvidia", name: "a100", interface: "sxm5", memorySize: "80Gi" });
      const otherMemory = createInventoryGpuDevice({ vendor: "nvidia", name: "h100", interface: "sxm4", memorySize: "40Gi" });
      const otherVendor = createInventoryGpuDevice({ vendor: "amd", name: "h100", interface: "oam", memorySize: "80Gi" });
      const match = createInventoryGpuDevice({ vendor: "nvidia", name: "h100", interface: "sxm5", memorySize: "80Gi" });
      const node = createInventoryGpuNode({ gpus: [otherModel, otherMemory, otherVendor, match, pcie] });

      expect(fromInventoryGpuNodes([node], { vendor: "nvidia", model: "h100", memorySize: "80Gi" }).map(row => row.interface)).toEqual(["sxm5"]);
    });

    it("leaves out a node with no device matching the filters", () => {
      const node = createInventoryGpuNode({ gpus: [createInventoryGpuDevice({ vendor: "nvidia", name: "h100", memorySize: "80Gi" })] });

      expect(fromInventoryGpuNodes([node], { vendor: "NVIDIA" })).toEqual([]);
      expect(fromInventoryGpuNodes([node], { model: "a100" })).toEqual([]);
      expect(fromInventoryGpuNodes([node], { memorySize: "40Gi" })).toEqual([]);
    });

    it("keeps only the nodes of the provider address or host uri asked for", () => {
      const first = createInventoryGpuNode({ owner: "akash1first", hostUri: "https://first:8443" });
      const second = createInventoryGpuNode({ owner: "akash1second", hostUri: "https://second:8443" });

      expect(fromInventoryGpuNodes([first, second], { providerAddress: "akash1second" }).map(row => row.hostUri)).toEqual(["https://second:8443"]);
      expect(fromInventoryGpuNodes([first, second], { providerHostUri: "https://first:8443" }).map(row => row.hostUri)).toEqual(["https://first:8443"]);
      expect(fromInventoryGpuNodes([first, second], { providerAddress: "akash1first", providerHostUri: "https://second:8443" })).toEqual([]);
    });

    it("treats an empty filter value as a filter, like the chain query", () => {
      expect(fromInventoryGpuNodes([createInventoryGpuNode()], { vendor: "" })).toEqual([]);
      expect(fromInventoryGpuNodes([createInventoryGpuNode()], { providerAddress: "" })).toEqual([]);
    });
  });

  describe(toGpuPricingRows.name, () => {
    it("prices a node by its first device with the allocation capped at what is allocatable", () => {
      const h100 = createInventoryGpuDevice({ vendor: "nvidia", name: "h100", modelId: "2330", interface: "sxm5", memorySize: "80Gi" });
      const node = createInventoryGpuNode({
        owner: "akash1owner",
        hostUri: "https://p1:8443",
        name: "node1",
        gpuAllocatable: 4,
        gpuAllocated: 6,
        gpus: [h100, createInventoryGpuDevice()]
      });

      expect(toGpuPricingRows([node], new Map())).toEqual([
        {
          hostUri: "https://p1:8443",
          owner: "akash1owner",
          name: "node1",
          allocatable: 4,
          allocated: 4,
          modelId: "2330",
          vendor: "nvidia",
          modelName: "h100",
          interface: "sxm5",
          memorySize: "80Gi"
        }
      ]);
    });

    it("keeps an allocation below what is allocatable", () => {
      expect(toGpuPricingRows([createInventoryGpuNode({ gpuAllocatable: 8, gpuAllocated: 3 })], new Map())[0].allocated).toBe(3);
    });

    it("prices by the newest owner the chain lists for the host", () => {
      const node = createInventoryGpuNode({ owner: "akash1older", hostUri: "https://p1:8443" });

      expect(toGpuPricingRows([node], new Map([["https://p1:8443", "akash1newer"]]))[0].owner).toBe("akash1newer");
    });

    it("leaves out a node without devices", () => {
      expect(toGpuPricingRows([createInventoryGpuNode({ gpus: [] })], new Map())).toEqual([]);
    });
  });

  describe(groupGpusForPricing.name, () => {
    it("groups nodes by vendor, model, interface and ram and sums them per provider host", () => {
      const gpus = groupGpusForPricing([
        aPricingRow({ owner: "akash1a", hostUri: "https://a", allocatable: 4, allocated: 4 }),
        aPricingRow({ owner: "akash1a", hostUri: "https://a", allocatable: 2, allocated: 1 }),
        aPricingRow({ owner: "akash1b", hostUri: "https://b", allocatable: 8, allocated: 8 }),
        aPricingRow({ owner: "akash1c", hostUri: "https://c", allocatable: 1, allocated: 1, memorySize: "40Gi" })
      ]);

      expect(gpus).toEqual([
        {
          vendor: "nvidia",
          model: "h100",
          ram: "80Gi",
          interface: "sxm5",
          allocatable: 14,
          allocated: 13,
          providers: [
            { owner: "akash1a", hostUri: "https://a", allocatable: 6, allocated: 5 },
            { owner: "akash1b", hostUri: "https://b", allocatable: 8, allocated: 8 }
          ],
          availableProviders: [{ owner: "akash1a", hostUri: "https://a", allocatable: 6, allocated: 5 }]
        },
        {
          vendor: "nvidia",
          model: "h100",
          ram: "40Gi",
          interface: "sxm5",
          allocatable: 1,
          allocated: 1,
          providers: [{ owner: "akash1c", hostUri: "https://c", allocatable: 1, allocated: 1 }],
          availableProviders: []
        }
      ]);
    });

    it.each([{ vendor: "amd" }, { modelName: "a100" }, { interface: "pcie" }, { memorySize: "40Gi" }])(
      "keeps a node differing by %o in its own group",
      difference => {
        expect(groupGpusForPricing([aPricingRow({}), aPricingRow(difference)])).toHaveLength(2);
      }
    );

    it("lists the provider of a lone node with free units as available", () => {
      const [gpu] = groupGpusForPricing([aPricingRow({ owner: "akash1a", hostUri: "https://a", allocatable: 2, allocated: 1 })]);

      expect(gpu.availableProviders).toEqual([{ owner: "akash1a", hostUri: "https://a", allocatable: 2, allocated: 1 }]);
    });

    it("lists a provider as available once a later node frees units", () => {
      const [gpu] = groupGpusForPricing([
        aPricingRow({ hostUri: "https://a", allocatable: 2, allocated: 2 }),
        aPricingRow({ hostUri: "https://a", allocatable: 2, allocated: 0 })
      ]);

      expect(gpu.availableProviders.map(provider => provider.allocatable - provider.allocated)).toEqual([2]);
    });
  });

  function aPricingRow(overrides: Partial<GpuPricingRow>): GpuPricingRow {
    return {
      hostUri: "https://a",
      owner: "akash1a",
      name: "node",
      allocatable: 1,
      allocated: 0,
      modelId: "2330",
      vendor: "nvidia",
      modelName: "h100",
      interface: "sxm5",
      memorySize: "80Gi",
      ...overrides
    };
  }
});
