import { describe, expect, it } from "vitest";

import type { ClusterState, GpuInfo, NodeState, ReservedResources } from "@src/types/inventory";
import { isEqualClusterState } from "./is-equal-cluster-state";

describe(isEqualClusterState.name, () => {
  describe("empty state", () => {
    it("considers two empty rows equal", () => {
      expect(isEqualClusterState(buildCluster(), buildCluster())).toBe(true);
    });

    it("considers a row equal to itself", () => {
      const row = buildCluster();
      expect(isEqualClusterState(row, row)).toBe(true);
    });
  });

  describe("all fields equal", () => {
    it("considers two structurally identical fully-populated rows equal", () => {
      const a = buildCluster({
        nodes: [buildNode({ name: "node-1" }), buildNode({ name: "node-2" })],
        storage: storageMap([{ class: "beta2", allocatable: 100n }]),
        leasedIp: { allocatable: 10n, allocated: 2n },
        reclamationWindow: 60,
        leaseCount: 3,
        deploymentCount: 2,
        reservations: { active: buildReserved({ cpuMillicores: 500n }), pending: buildReserved({ gpu: 1n }) }
      });
      const b = buildCluster({
        nodes: [buildNode({ name: "node-1" }), buildNode({ name: "node-2" })],
        storage: storageMap([{ class: "beta2", allocatable: 100n }]),
        leasedIp: { allocatable: 10n, allocated: 2n },
        reclamationWindow: 60,
        leaseCount: 3,
        deploymentCount: 2,
        reservations: { active: buildReserved({ cpuMillicores: 500n }), pending: buildReserved({ gpu: 1n }) }
      });

      expect(isEqualClusterState(a, b)).toBe(true);
    });
  });

  describe("ClusterState-nested differs", () => {
    it("returns false when a node's cpu allocatable differs", () => {
      const a = buildCluster({ nodes: [buildNode({ cpu: { allocatable: 1000n, allocated: 0n } })] });
      const b = buildCluster({ nodes: [buildNode({ cpu: { allocatable: 2000n, allocated: 0n } })] });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it("returns false when a node's cpu allocated differs", () => {
      const a = buildCluster({ nodes: [buildNode({ cpu: { allocatable: 1000n, allocated: 0n } })] });
      const b = buildCluster({ nodes: [buildNode({ cpu: { allocatable: 1000n, allocated: 500n } })] });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it("returns false when a node's memory differs", () => {
      const a = buildCluster({ nodes: [buildNode({ memory: { allocatable: 1000n, allocated: 0n } })] });
      const b = buildCluster({ nodes: [buildNode({ memory: { allocatable: 2000n, allocated: 0n } })] });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it("returns false when a node's ephemeralStorage differs", () => {
      const a = buildCluster({ nodes: [buildNode({ ephemeralStorage: { allocatable: 1000n, allocated: 0n } })] });
      const b = buildCluster({ nodes: [buildNode({ ephemeralStorage: { allocatable: 2000n, allocated: 0n } })] });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it("returns false when a node's name differs", () => {
      const a = buildCluster({ nodes: [buildNode({ name: "node-1" })] });
      const b = buildCluster({ nodes: [buildNode({ name: "node-2" })] });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it("returns false when a node's gpu quantity differs", () => {
      const a = buildCluster({ nodes: [buildNode({ gpu: { quantity: { allocatable: 1n, allocated: 0n }, info: [gpu("nvidia", "a100")] } })] });
      const b = buildCluster({ nodes: [buildNode({ gpu: { quantity: { allocatable: 2n, allocated: 0n }, info: [gpu("nvidia", "a100")] } })] });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it("returns false when a node's gpu info differs", () => {
      const a = buildCluster({ nodes: [buildNode({ gpu: { quantity: { allocatable: 1n, allocated: 0n }, info: [gpu("nvidia", "a100")] } })] });
      const b = buildCluster({ nodes: [buildNode({ gpu: { quantity: { allocatable: 1n, allocated: 0n }, info: [gpu("amd", "mi300x")] } })] });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it("returns false when a node's reported CPU architecture changes", () => {
      const a = buildCluster({ nodes: [buildNode({ cpus: [{ vendor: "ampere", model: "altra", arch: "" }] })] });
      const b = buildCluster({ nodes: [buildNode({ cpus: [{ vendor: "ampere", model: "altra", arch: "arm64" }] })] });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it("returns false when a node's storageClasses differ", () => {
      const a = buildCluster({ nodes: [buildNode({ storageClasses: ["beta2"] })] });
      const b = buildCluster({ nodes: [buildNode({ storageClasses: ["beta3"] })] });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it("returns false when cluster-level storage class differs", () => {
      const a = buildCluster({ storage: storageMap([{ class: "beta2", allocatable: 100n }]) });
      const b = buildCluster({ storage: storageMap([{ class: "beta3", allocatable: 100n }]) });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it("returns false when cluster-level storage quantity differs", () => {
      const a = buildCluster({ storage: storageMap([{ class: "beta2", allocatable: 100n }]) });
      const b = buildCluster({ storage: storageMap([{ class: "beta2", allocatable: 200n }]) });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it("returns false when node count differs", () => {
      const a = buildCluster({ nodes: [buildNode({ name: "node-1" })] });
      const b = buildCluster({ nodes: [buildNode({ name: "node-1" }), buildNode({ name: "node-2" })] });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it("returns false when leasedIp allocatable differs", () => {
      const a = buildCluster({ leasedIp: { allocatable: 10n, allocated: 0n } });
      const b = buildCluster({ leasedIp: { allocatable: 20n, allocated: 0n } });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it("returns false when leasedIp allocated differs", () => {
      const a = buildCluster({ leasedIp: { allocatable: 10n, allocated: 0n } });
      const b = buildCluster({ leasedIp: { allocatable: 10n, allocated: 5n } });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it("returns false when reclamationWindow differs", () => {
      const a = buildCluster({ reclamationWindow: 60 });
      const b = buildCluster({ reclamationWindow: 120 });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it("returns false when reclamationWindow is set on only one side", () => {
      const a = buildCluster({ reclamationWindow: 60 });
      const b = buildCluster();
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it("returns false when a node's reported vcore count changes", () => {
      const a = buildCluster({ nodes: [buildNode({ cpus: [{ vendor: "amd", model: "epyc", arch: "amd64", vcores: 32 }] })] });
      const b = buildCluster({ nodes: [buildNode({ cpus: [{ vendor: "amd", model: "epyc", arch: "amd64", vcores: 64 }] })] });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it.each([
      ["vendor", { vendor: "intel", model: "epyc", arch: "amd64", vcores: 32 }],
      ["model", { vendor: "amd", model: "ryzen", arch: "amd64", vcores: 32 }]
    ])("returns false when a node's reported CPU %s changes", (_field, changedCpu) => {
      const a = buildCluster({ nodes: [buildNode({ cpus: [{ vendor: "amd", model: "epyc", arch: "amd64", vcores: 32 }] })] });
      const b = buildCluster({ nodes: [buildNode({ cpus: [changedCpu] })] });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it("considers nodes reporting the same CPUs in another order equal", () => {
      const epyc = { vendor: "amd", model: "epyc", arch: "amd64", vcores: 32 };
      const xeon = { vendor: "intel", model: "xeon", arch: "amd64", vcores: 16 };
      const a = buildCluster({ nodes: [buildNode({ cpus: [epyc, xeon] })] });
      const b = buildCluster({ nodes: [buildNode({ cpus: [xeon, epyc] })] });
      expect(isEqualClusterState(a, b)).toBe(true);
    });

    it("returns false when the lease count differs", () => {
      const a = buildCluster({ leaseCount: 3 });
      const b = buildCluster({ leaseCount: 4 });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it("returns false when the deployment count differs", () => {
      const a = buildCluster({ deploymentCount: 3 });
      const b = buildCluster({ deploymentCount: 4 });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it.each(["cpuMillicores", "memory", "gpu", "ephemeralStorage", "persistentStorage"] as const)("returns false when active reserved %s differs", resource => {
      const a = buildCluster({ reservations: { active: buildReserved({ [resource]: 1n }), pending: buildReserved() } });
      const b = buildCluster({ reservations: { active: buildReserved({ [resource]: 2n }), pending: buildReserved() } });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it("returns false when pending reserved resources differ", () => {
      const a = buildCluster({ reservations: { active: buildReserved(), pending: buildReserved({ gpu: 1n }) } });
      const b = buildCluster({ reservations: { active: buildReserved(), pending: buildReserved({ gpu: 2n }) } });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it("returns false when reservations are set on only one side", () => {
      const reservations = { active: buildReserved(), pending: buildReserved() };
      expect(isEqualClusterState(buildCluster({ reservations }), buildCluster())).toBe(false);
      expect(isEqualClusterState(buildCluster(), buildCluster({ reservations }))).toBe(false);
    });
  });

  describe("order-insensitive comparison", () => {
    it("ignores order of nodes", () => {
      const a = buildCluster({ nodes: [buildNode({ name: "node-1" }), buildNode({ name: "node-2" })] });
      const b = buildCluster({ nodes: [buildNode({ name: "node-2" }), buildNode({ name: "node-1" })] });
      expect(isEqualClusterState(a, b)).toBe(true);
    });

    it("ignores order of gpu info within a node", () => {
      const a = buildCluster({
        nodes: [buildNode({ gpu: { quantity: { allocatable: 3n, allocated: 0n }, info: [gpu("nvidia", "a100"), gpu("amd", "mi300x")] } })]
      });
      const b = buildCluster({
        nodes: [buildNode({ gpu: { quantity: { allocatable: 3n, allocated: 0n }, info: [gpu("amd", "mi300x"), gpu("nvidia", "a100")] } })]
      });
      expect(isEqualClusterState(a, b)).toBe(true);
    });

    it("ignores order of storage classes within a node", () => {
      const a = buildCluster({ nodes: [buildNode({ storageClasses: ["beta2", "beta3"] })] });
      const b = buildCluster({ nodes: [buildNode({ storageClasses: ["beta3", "beta2"] })] });
      expect(isEqualClusterState(a, b)).toBe(true);
    });
  });

  describe("repeated entries within a node", () => {
    it("returns false when one of two identical CPUs changes its vcore count", () => {
      const epyc = { vendor: "amd", model: "epyc", arch: "amd64", vcores: 32 };
      const a = buildCluster({ nodes: [buildNode({ cpus: [epyc, epyc] })] });
      const b = buildCluster({ nodes: [buildNode({ cpus: [epyc, { ...epyc, vcores: 64 }] })] });
      expect(isEqualClusterState(a, b)).toBe(false);
      expect(isEqualClusterState(b, a)).toBe(false);
    });

    it("returns false when a node reports an extra CPU", () => {
      const epyc = { vendor: "amd", model: "epyc", arch: "amd64", vcores: 32 };
      const xeon = { vendor: "intel", model: "xeon", arch: "amd64", vcores: 16 };
      const a = buildCluster({ nodes: [buildNode({ cpus: [epyc] })] });
      const b = buildCluster({ nodes: [buildNode({ cpus: [epyc, xeon] })] });
      expect(isEqualClusterState(a, b)).toBe(false);
      expect(isEqualClusterState(b, a)).toBe(false);
    });

    it("returns false when one of two identical GPUs is replaced", () => {
      const a = buildCluster({
        nodes: [buildNode({ gpu: { quantity: { allocatable: 2n, allocated: 0n }, info: [gpu("nvidia", "a100"), gpu("nvidia", "a100")] } })]
      });
      const b = buildCluster({
        nodes: [buildNode({ gpu: { quantity: { allocatable: 2n, allocated: 0n }, info: [gpu("nvidia", "a100"), gpu("amd", "mi300x")] } })]
      });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it("returns false when one of two identical storage classes is replaced", () => {
      const a = buildCluster({ nodes: [buildNode({ storageClasses: ["beta2", "beta2"] })] });
      const b = buildCluster({ nodes: [buildNode({ storageClasses: ["beta2", "beta3"] })] });
      expect(isEqualClusterState(a, b)).toBe(false);
    });

    it("considers nodes reporting the same repeated CPUs equal", () => {
      const epyc = { vendor: "amd", model: "epyc", arch: "amd64", vcores: 32 };
      const a = buildCluster({ nodes: [buildNode({ cpus: [epyc, epyc] })] });
      const b = buildCluster({ nodes: [buildNode({ cpus: [{ ...epyc }, { ...epyc }] })] });
      expect(isEqualClusterState(a, b)).toBe(true);
    });
  });

  describe("gpu identity fields", () => {
    it.each([["vendor"], ["name"], ["modelId"], ["interface"], ["memorySize"]] as const)("returns false when a node's GPU %s changes", field => {
      const original = gpu("nvidia", "a100");
      const a = buildCluster({ nodes: [buildNode({ gpu: { quantity: { allocatable: 1n, allocated: 0n }, info: [original] } })] });
      const b = buildCluster({ nodes: [buildNode({ gpu: { quantity: { allocatable: 1n, allocated: 0n }, info: [{ ...original, [field]: "changed" }] } })] });
      expect(isEqualClusterState(a, b)).toBe(false);
    });
  });
});

function gpu(vendor: string, name: string): GpuInfo {
  return { vendor, name, modelId: "", interface: "", memorySize: "" };
}

function storageMap(pools: { class: string; allocatable: bigint; allocated?: bigint }[]): ClusterState["storage"] {
  const result: NonNullable<ClusterState["storage"]> = Object.create(null);
  for (const pool of pools) {
    result[pool.class] = { class: pool.class, quantity: { allocatable: pool.allocatable, allocated: pool.allocated ?? 0n } };
  }
  return result;
}

function buildCluster(overrides: Partial<ClusterState> = {}) {
  const cluster: ClusterState = {
    nodes: overrides.nodes ?? [],
    storage: overrides.storage ?? Object.create(null),
    leasedIp: overrides.leasedIp,
    reclamationWindow: overrides.reclamationWindow,
    leaseCount: overrides.leaseCount,
    deploymentCount: overrides.deploymentCount,
    reservations: overrides.reservations
  };
  return cluster;
}

function buildReserved(overrides: Partial<ReservedResources> = {}): ReservedResources {
  return { cpuMillicores: 0n, memory: 0n, gpu: 0n, ephemeralStorage: 0n, persistentStorage: 0n, ...overrides };
}

function buildNode(overrides?: Partial<NodeState>): NodeState {
  return {
    name: "node-1",
    cpu: { allocatable: 0n, allocated: 0n },
    memory: { allocatable: 0n, allocated: 0n },
    ephemeralStorage: { allocatable: 0n, allocated: 0n },
    gpu: { quantity: { allocatable: 0n, allocated: 0n }, info: [] },
    storageClasses: [],
    cpus: [],
    ...overrides
  };
}
