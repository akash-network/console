import { describe, expect, it } from "vitest";

import type { GpuInfo, NodeState, RawPair } from "@src/types/inventory";
import { summarizeProviderDay } from "./provider-day-summary";

const ZERO_TOTALS = { cpu: 0n, gpu: 0n, memory: 0n, ephemeralStorage: 0n, persistentStorage: 0n };

describe(summarizeProviderDay.name, () => {
  it("summarizes an empty inventory as zeros", () => {
    expect(summarizeProviderDay({})).toEqual({
      active: ZERO_TOTALS,
      pending: ZERO_TOTALS,
      available: ZERO_TOTALS,
      leaseCount: 0,
      deploymentCount: 0,
      nodeCount: 0,
      gpuNodeCount: 0,
      gpus: []
    });
  });

  it("takes the active and pending resources from the provider's reservations", () => {
    const summary = summarizeProviderDay({
      reservations: {
        active: { cpuMillicores: 4000, gpu: 2, memory: 8n, ephemeralStorage: 16, persistentStorage: 32 },
        pending: { cpuMillicores: 500n, gpu: 1n, memory: 2, ephemeralStorage: 4n, persistentStorage: 6n }
      }
    });

    expect(summary.active).toEqual({ cpu: 4000n, gpu: 2n, memory: 8n, ephemeralStorage: 16n, persistentStorage: 32n });
    expect(summary.pending).toEqual({ cpu: 500n, gpu: 1n, memory: 2n, ephemeralStorage: 4n, persistentStorage: 6n });
  });

  it("sums the free capacity of every node and storage pool as available", () => {
    const summary = summarizeProviderDay({
      nodes: [
        createNode({ cpu: pair(8000, 3000), memory: pair(100n, 40n), ephemeralStorage: pair(1000, 200), gpu: pair(4, 1) }),
        createNode({ cpu: pair(2000, 500), memory: pair(50, 10), ephemeralStorage: pair(300, 100), gpu: pair(2, 0) })
      ],
      storage: {
        beta2: { class: "beta2", quantity: pair(500, 100) },
        beta3: { class: "beta3", quantity: pair(70n, 20n) }
      }
    });

    expect(summary.available).toEqual({ cpu: 6500n, gpu: 5n, memory: 100n, ephemeralStorage: 1000n, persistentStorage: 450n });
  });

  it("counts an overcommitted node or pool as having nothing free", () => {
    const summary = summarizeProviderDay({
      nodes: [createNode({ cpu: pair(1000, 1500), memory: pair(10, 10), ephemeralStorage: pair(5, 9), gpu: pair(1, 2) }), createNode({ cpu: pair(1000, 0) })],
      storage: { beta2: { class: "beta2", quantity: pair(10, 30) } }
    });

    expect(summary.available).toEqual({ cpu: 1000n, gpu: 0n, memory: 0n, ephemeralStorage: 0n, persistentStorage: 0n });
  });

  it("counts a node reporting unlimited capacity as having nothing free, like the legacy indexer", () => {
    const summary = summarizeProviderDay({ nodes: [createNode({ cpu: pair(-1, 0), gpu: pair(-1, 0) })] });

    expect(summary.available.cpu).toBe(0n);
    expect(summary.gpuNodeCount).toBe(0);
    expect(summary.gpus).toEqual([]);
  });

  it("keeps the lease and deployment counts and counts the nodes", () => {
    const summary = summarizeProviderDay({
      leaseCount: 7,
      deploymentCount: 5,
      nodes: [createNode({ gpu: pair(0, 0) }), createNode({ gpu: pair(1, 0), gpus: [gpu("nvidia", "t4")] }), createNode({ gpu: pair(2, 0) })]
    });

    expect(summary.leaseCount).toBe(7);
    expect(summary.deploymentCount).toBe(5);
    expect(summary.nodeCount).toBe(3);
    expect(summary.gpuNodeCount).toBe(2);
  });

  it("counts each gpu model's nodes, gpus and leased gpus", () => {
    const summary = summarizeProviderDay({
      nodes: [
        createNode({ gpu: pair(8, 3), gpus: Array.from({ length: 8 }, () => gpu("nvidia", "h100")) }),
        createNode({ gpu: pair(4, 4), gpus: Array.from({ length: 4 }, () => gpu("nvidia", "h100")) }),
        createNode({ gpu: pair(2, 1), gpus: [gpu("amd", "mi300x"), gpu("amd", "mi300x")] })
      ]
    });

    expect(summary.gpus).toEqual([
      { vendor: "amd", model: "mi300x", nodeCount: 1, totalGpus: 2, leasedGpus: 1 },
      { vendor: "nvidia", model: "h100", nodeCount: 2, totalGpus: 12, leasedGpus: 7 }
    ]);
  });

  it("shares a mixed node's leased gpus out over its models by how many gpus of each it has", () => {
    const summary = summarizeProviderDay({
      nodes: [createNode({ gpu: pair(4, 2n), gpus: [gpu("nvidia", "a100"), gpu("nvidia", "a100"), gpu("nvidia", "a100"), gpu("nvidia", "t4")] })]
    });

    expect(summary.gpus).toEqual([
      { vendor: "nvidia", model: "a100", nodeCount: 1, totalGpus: 3, leasedGpus: 1.5 },
      { vendor: "nvidia", model: "t4", nodeCount: 1, totalGpus: 1, leasedGpus: 0.5 }
    ]);
  });

  it("files a gpu node that reports no gpu details under an unknown model with no gpus", () => {
    const summary = summarizeProviderDay({ nodes: [createNode({ gpu: pair(2, 1), gpus: [] })] });

    expect(summary.gpus).toEqual([{ vendor: "Unknown", model: "Unknown", nodeCount: 1, totalGpus: 0, leasedGpus: 0 }]);
  });

  it("tells apart models whose vendor and name only match once joined", () => {
    const summary = summarizeProviderDay({
      nodes: [createNode({ gpu: pair(2, 0), gpus: [gpu("a", "b/c"), gpu("a/b", "c")] })]
    });

    expect(summary.gpus.map(({ vendor, model }) => [vendor, model])).toEqual([
      ["a", "b/c"],
      ["a/b", "c"]
    ]);
  });

  it("orders models by vendor, then by model", () => {
    const summary = summarizeProviderDay({
      nodes: [createNode({ gpu: pair(3, 0), gpus: [gpu("nvidia", "t4"), gpu("amd", "mi300x"), gpu("nvidia", "a100")] })]
    });

    expect(summary.gpus.map(({ vendor, model }) => `${vendor}/${model}`)).toEqual(["amd/mi300x", "nvidia/a100", "nvidia/t4"]);
  });
});

function pair(allocatable: number | bigint, allocated: number | bigint): RawPair {
  return { allocatable, allocated };
}

function gpu(vendor: string, name: string): GpuInfo {
  return { vendor, name, modelId: "", interface: "pcie", memorySize: "16Gi" };
}

function createNode(input: { cpu?: RawPair; memory?: RawPair; ephemeralStorage?: RawPair; gpu?: RawPair; gpus?: GpuInfo[] }): NodeState {
  return {
    name: "node",
    cpu: input.cpu ?? pair(0, 0),
    memory: input.memory ?? pair(0, 0),
    ephemeralStorage: input.ephemeralStorage ?? pair(0, 0),
    gpu: { quantity: input.gpu ?? pair(0, 0), info: input.gpus ?? [] },
    storageClasses: [],
    cpus: []
  };
}
