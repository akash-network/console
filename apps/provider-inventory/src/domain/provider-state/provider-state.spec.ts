import { describe, expect, it } from "vitest";

import type { ClusterState, NodeState, ReservedResources } from "@src/types/inventory";
import { addQuantities, freeQuantity, summarizeCluster, sumNetworkCapacity, toSafeQuantity } from "./provider-state";

describe("provider state", () => {
  describe(toSafeQuantity.name, () => {
    it("keeps a number that fits a JSON number exactly", () => {
      expect(toSafeQuantity(4096)).toBe(4096);
    });

    it("converts a bigint that fits a JSON number exactly", () => {
      expect(toSafeQuantity(123n)).toBe(123);
    });

    it("clamps a negative quantity to zero", () => {
      expect(toSafeQuantity(-1n)).toBe(0);
      expect(toSafeQuantity(-5)).toBe(0);
    });

    it("clamps a quantity beyond 2^53 - 1 to 2^53 - 1", () => {
      expect(toSafeQuantity(10n ** 60n)).toBe(Number.MAX_SAFE_INTEGER);
      expect(toSafeQuantity(BigInt(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER);
      expect(toSafeQuantity(BigInt(Number.MAX_SAFE_INTEGER) - 1n)).toBe(Number.MAX_SAFE_INTEGER - 1);
    });

    it("drops the fraction of a fractional number", () => {
      expect(toSafeQuantity(2.9)).toBe(2);
    });

    it("answers zero for a value that is not a quantity", () => {
      expect(toSafeQuantity(undefined)).toBe(0);
      expect(toSafeQuantity("12")).toBe(0);
      expect(toSafeQuantity(Number.POSITIVE_INFINITY)).toBe(0);
      expect(toSafeQuantity(Number.NaN)).toBe(0);
    });
  });

  describe(addQuantities.name, () => {
    it("adds quantities", () => {
      expect(addQuantities([1, 2, 3])).toBe(6);
    });

    it("answers zero for no quantities", () => {
      expect(addQuantities([])).toBe(0);
    });

    it("saturates at 2^53 - 1", () => {
      expect(addQuantities([Number.MAX_SAFE_INTEGER, 1])).toBe(Number.MAX_SAFE_INTEGER);
    });
  });

  describe(freeQuantity.name, () => {
    it("subtracts allocated from allocatable", () => {
      expect(freeQuantity({ allocatable: 10n, allocated: 4n })).toBe(6);
    });

    it("counts an overcommitted pair as nothing free", () => {
      expect(freeQuantity({ allocatable: 4, allocated: 10 })).toBe(0);
    });

    it("counts the -1 unlimited sentinel as nothing free", () => {
      expect(freeQuantity({ allocatable: -1n, allocated: 0n })).toBe(0);
    });

    it("counts a missing pair as nothing free", () => {
      expect(freeQuantity(undefined)).toBe(0);
    });
  });

  describe(summarizeCluster.name, () => {
    it("reports reservations as active and pending and free node capacity as available", () => {
      const cluster: ClusterState = {
        nodes: [
          createNode({ cpu: [8000n, 3000n], memory: [64n, 16n], ephemeralStorage: [500n, 100n], gpu: [4n, 1n] }),
          createNode({ cpu: [4000n, 5000n], memory: [32n, 0n], ephemeralStorage: [200n, 50n], gpu: [2n, 2n] })
        ],
        storage: {
          beta2: { class: "beta2", quantity: { allocatable: 1000n, allocated: 400n } },
          beta3: { class: "beta3", quantity: { allocatable: 100n, allocated: 300n } }
        },
        reservations: {
          active: createReserved({ cpuMillicores: 2500n, memory: 12n, gpu: 1n, ephemeralStorage: 90n, persistentStorage: 350n }),
          pending: createReserved({ cpuMillicores: 500n, memory: 4n, gpu: 2n, ephemeralStorage: 10n, persistentStorage: 50n })
        }
      };

      expect(summarizeCluster(cluster).stats).toEqual({
        cpu: { active: 2500, pending: 500, available: 5000 },
        gpu: { active: 1, pending: 2, available: 3 },
        memory: { active: 12, pending: 4, available: 80 },
        ephemeralStorage: { active: 90, pending: 10, available: 550 },
        persistentStorage: { active: 350, pending: 50, available: 600 }
      });
    });

    it("reports zeros and no nodes for an inventory that was never streamed", () => {
      const summary = summarizeCluster({});

      expect(summary).toEqual({
        stats: {
          cpu: { active: 0, pending: 0, available: 0 },
          gpu: { active: 0, pending: 0, available: 0 },
          memory: { active: 0, pending: 0, available: 0 },
          ephemeralStorage: { active: 0, pending: 0, available: 0 },
          persistentStorage: { active: 0, pending: 0, available: 0 }
        },
        leaseCount: null,
        deploymentCount: null,
        nodes: []
      });
    });

    it("reports the lease and deployment counts the provider streamed", () => {
      const summary = summarizeCluster({ leaseCount: 7, deploymentCount: 5 });

      expect(summary.leaseCount).toBe(7);
      expect(summary.deploymentCount).toBe(5);
    });

    it("maps each node with its allocation, devices and storage capabilities", () => {
      const node = createNode({ cpu: [8000n, 3000n], memory: [64n, 16n], ephemeralStorage: [500n, 100n], gpu: [4n, 1n] });
      node.storageClasses = ["beta1", "beta3"];
      node.gpu.info = [{ vendor: "nvidia", name: "h100", modelId: "2330", interface: "sxm5", memorySize: "80Gi" }];
      node.cpus = [
        { vendor: "GenuineIntel", model: "Xeon", arch: "amd64", vcores: 64 },
        { vendor: "AuthenticAMD", model: "EPYC", arch: "" }
      ];

      expect(summarizeCluster({ nodes: [node] }).nodes).toEqual([
        {
          name: "node-1",
          cpuAllocatable: 8000,
          cpuAllocated: 3000,
          memoryAllocatable: 64,
          memoryAllocated: 16,
          ephemeralStorageAllocatable: 500,
          ephemeralStorageAllocated: 100,
          gpuAllocatable: 4,
          gpuAllocated: 1,
          storageClasses: ["beta1", "beta3"],
          capabilitiesStorageHDD: true,
          capabilitiesStorageSSD: false,
          capabilitiesStorageNVME: true,
          gpus: [{ vendor: "nvidia", name: "h100", modelId: "2330", interface: "sxm5", memorySize: "80Gi" }],
          cpus: [
            { vendor: "GenuineIntel", model: "Xeon", vcores: 64, arch: "amd64" },
            { vendor: "AuthenticAMD", model: "EPYC", vcores: null, arch: null }
          ]
        }
      ]);
    });

    it("reports the SSD capability for a node offering beta2", () => {
      const node = createNode({});
      node.storageClasses = ["beta2"];

      const [mapped] = summarizeCluster({ nodes: [node] }).nodes;

      expect(mapped).toMatchObject({ capabilitiesStorageHDD: false, capabilitiesStorageSSD: true, capabilitiesStorageNVME: false });
    });

    it("tolerates a node stored before cpus, gpu devices and storage classes were kept", () => {
      const node = { name: "old-node", cpu: { allocatable: 1000, allocated: 0 } } as NodeState;

      const [mapped] = summarizeCluster({ nodes: [node] }).nodes;

      expect(mapped).toMatchObject({ name: "old-node", cpuAllocatable: 1000, gpuAllocatable: 0, storageClasses: [], gpus: [], cpus: [] });
    });

    it("clamps quantities a provider reports beyond what a JSON number carries", () => {
      const huge = 10n ** 40n;
      const cluster: ClusterState = {
        nodes: [createNode({ cpu: [huge, 0n], memory: [huge, -5n], ephemeralStorage: [-1n, 0n], gpu: [huge, huge] })],
        leaseCount: Number.MAX_VALUE,
        reservations: { active: createReserved({ memory: huge }), pending: createReserved({ gpu: -3n }) }
      };

      const summary = summarizeCluster(cluster);

      expect(summary.stats.cpu.available).toBe(Number.MAX_SAFE_INTEGER);
      expect(summary.stats.memory).toEqual({ active: Number.MAX_SAFE_INTEGER, pending: 0, available: Number.MAX_SAFE_INTEGER });
      expect(summary.stats.ephemeralStorage.available).toBe(0);
      expect(summary.stats.gpu).toEqual({ active: 0, pending: 0, available: 0 });
      expect(summary.leaseCount).toBe(Number.MAX_SAFE_INTEGER);
      expect(summary.nodes[0]).toMatchObject({ memoryAllocated: 0, ephemeralStorageAllocatable: 0, gpuAllocatable: Number.MAX_SAFE_INTEGER });
      expect(() => JSON.stringify(summary)).not.toThrow();
    });
  });

  describe(sumNetworkCapacity.name, () => {
    it("adds up every provider's resources and counts providers and nodes", () => {
      const first: ClusterState = {
        nodes: [createNode({ cpu: [4000n, 1000n], memory: [10n, 2n], ephemeralStorage: [100n, 0n], gpu: [2n, 1n] })],
        storage: { beta2: { class: "beta2", quantity: { allocatable: 50n, allocated: 20n } } },
        reservations: {
          active: createReserved({ cpuMillicores: 1000n, memory: 2n, gpu: 1n, ephemeralStorage: 5n, persistentStorage: 20n }),
          pending: createReserved({ cpuMillicores: 100n, memory: 1n, ephemeralStorage: 1n, persistentStorage: 2n })
        }
      };
      const second: ClusterState = {
        nodes: [createNode({ cpu: [2000n, 0n], memory: [8n, 0n] }), createNode({ cpu: [2000n, 500n] })],
        reservations: { active: createReserved({ cpuMillicores: 500n }), pending: createReserved({ gpu: 1n }) }
      };

      expect(sumNetworkCapacity([first, second])).toEqual({
        activeProviderCount: 2,
        nodeCount: 3,
        resources: {
          cpu: { active: 1500, pending: 100, available: 6500, total: 8100 },
          gpu: { active: 1, pending: 1, available: 1, total: 3 },
          memory: { active: 2, pending: 1, available: 16, total: 19 },
          storage: {
            ephemeral: { active: 5, pending: 1, available: 100, total: 106 },
            persistent: { active: 20, pending: 2, available: 30, total: 52 },
            total: { active: 25, pending: 3, available: 130, total: 158 }
          }
        }
      });
    });

    it("answers zeros when no provider is online", () => {
      const capacity = sumNetworkCapacity([]);

      expect(capacity.activeProviderCount).toBe(0);
      expect(capacity.nodeCount).toBe(0);
      expect(capacity.resources.cpu).toEqual({ active: 0, pending: 0, available: 0, total: 0 });
    });

    it("saturates totals instead of overflowing when a provider reports huge quantities", () => {
      const huge = 10n ** 40n;

      const capacity = sumNetworkCapacity([{ nodes: [createNode({ cpu: [huge, 0n] })] }, { nodes: [createNode({ cpu: [4000n, 0n] })] }]);

      expect(capacity.resources.cpu).toEqual({ active: 0, pending: 0, available: Number.MAX_SAFE_INTEGER, total: Number.MAX_SAFE_INTEGER });
    });
  });

  function createNode(input: { cpu?: [bigint, bigint]; memory?: [bigint, bigint]; ephemeralStorage?: [bigint, bigint]; gpu?: [bigint, bigint] }): NodeState {
    const pair = (values: [bigint, bigint] = [0n, 0n]) => ({ allocatable: values[0], allocated: values[1] });

    return {
      name: "node-1",
      cpu: pair(input.cpu),
      memory: pair(input.memory),
      ephemeralStorage: pair(input.ephemeralStorage),
      gpu: { quantity: pair(input.gpu), info: [] },
      storageClasses: [],
      cpus: []
    };
  }

  function createReserved(overrides: Partial<ReservedResources>): ReservedResources {
    return { cpuMillicores: 0n, memory: 0n, gpu: 0n, ephemeralStorage: 0n, persistentStorage: 0n, ...overrides };
  }
});
