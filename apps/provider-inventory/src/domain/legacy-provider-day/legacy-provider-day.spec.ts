import { describe, expect, it } from "vitest";

import type { LegacyProviderSnapshot, LegacyResources, LegacySnapshotNode } from "./legacy-provider-day";
import { toLegacyProviderDayRecord } from "./legacy-provider-day";

const ZERO_TOTALS = { cpu: 0n, gpu: 0n, memory: 0n, ephemeralStorage: 0n, persistentStorage: 0n };
const NO_RESOURCES: LegacyResources = { cpu: null, gpu: null, memory: null, ephemeralStorage: null, persistentStorage: null };

describe(toLegacyProviderDayRecord.name, () => {
  it("keeps the provider, its host and the time of the snapshot", () => {
    const checkDate = new Date("2026-03-01T23:45:00.000Z");

    const record = toLegacyProviderDayRecord(createSnapshot({ owner: "akash1a", hostUri: "https://a:8443", checkDate }));

    expect(record).toMatchObject({ owner: "akash1a", hostUri: "https://a:8443", lastSeenAt: checkDate });
  });

  it("takes the active, pending and available resources and the counts from the snapshot's totals", () => {
    const record = toLegacyProviderDayRecord(
      createSnapshot({
        leaseCount: 7,
        deploymentCount: 5,
        active: { cpu: 1000n, gpu: 1n, memory: 2n, ephemeralStorage: 3n, persistentStorage: 4n },
        pending: { cpu: 500n, gpu: 2n, memory: 5n, ephemeralStorage: 6n, persistentStorage: 7n },
        available: { cpu: 9000n, gpu: 3n, memory: 8n, ephemeralStorage: 9n, persistentStorage: 10n }
      })
    );

    expect(record).toMatchObject({
      leaseCount: 7,
      deploymentCount: 5,
      active: { cpu: 1000n, gpu: 1n, memory: 2n, ephemeralStorage: 3n, persistentStorage: 4n },
      pending: { cpu: 500n, gpu: 2n, memory: 5n, ephemeralStorage: 6n, persistentStorage: 7n },
      available: { cpu: 9000n, gpu: 3n, memory: 8n, ephemeralStorage: 9n, persistentStorage: 10n }
    });
  });

  it("reads a total or count the snapshot left empty as zero", () => {
    const record = toLegacyProviderDayRecord(createSnapshot({}));

    expect(record).toMatchObject({ leaseCount: 0, deploymentCount: 0, active: ZERO_TOTALS, pending: ZERO_TOTALS, available: ZERO_TOTALS });
  });

  it("keeps the snapshot's available totals rather than summing its nodes", () => {
    const record = toLegacyProviderDayRecord(
      createSnapshot({
        available: { ...NO_RESOURCES, cpu: 1000n },
        nodes: [createNode({ gpuAllocatable: 2n, gpuAllocated: 0n, gpus: [{ vendor: "nvidia", name: "t4" }] })]
      })
    );

    expect(record.available).toEqual({ ...ZERO_TOTALS, cpu: 1000n });
  });

  it("counts the snapshot's nodes and the ones with gpus", () => {
    const record = toLegacyProviderDayRecord(
      createSnapshot({
        nodes: [
          createNode({ gpuAllocatable: 0n }),
          createNode({ gpuAllocatable: null }),
          createNode({ gpuAllocatable: 1n, gpus: [{ vendor: "nvidia", name: "t4" }] })
        ]
      })
    );

    expect(record).toMatchObject({ nodeCount: 3, gpuNodeCount: 1 });
  });

  it("shares a node's allocated gpus out over its gpus per vendor and model", () => {
    const record = toLegacyProviderDayRecord(
      createSnapshot({
        nodes: [
          createNode({
            gpuAllocatable: 3n,
            gpuAllocated: 1n,
            gpus: [
              { vendor: "nvidia", name: "a100" },
              { vendor: "nvidia", name: "a100" },
              { vendor: "nvidia", name: "h100" }
            ]
          }),
          createNode({ gpuAllocatable: 1n, gpuAllocated: 1n, gpus: [{ vendor: "nvidia", name: "h100" }] })
        ]
      })
    );

    expect(record.gpus).toEqual([
      { vendor: "nvidia", model: "a100", nodeCount: 1, totalGpus: 2, leasedGpus: 2 / 3 },
      { vendor: "nvidia", model: "h100", nodeCount: 2, totalGpus: 2, leasedGpus: 1 / 3 + 1 }
    ]);
  });

  it("files a gpu node without gpu entries and a gpu entry without vendor or name under Unknown", () => {
    const record = toLegacyProviderDayRecord(
      createSnapshot({
        nodes: [
          createNode({ gpuAllocatable: 2n, gpuAllocated: 1n }),
          createNode({
            gpuAllocatable: 2n,
            gpuAllocated: null,
            gpus: [
              { vendor: null, name: "t4" },
              { vendor: "nvidia", name: null }
            ]
          })
        ]
      })
    );

    expect(record.gpus).toEqual([
      { vendor: "nvidia", model: "Unknown", nodeCount: 1, totalGpus: 1, leasedGpus: 0 },
      { vendor: "Unknown", model: "t4", nodeCount: 1, totalGpus: 1, leasedGpus: 0 },
      { vendor: "Unknown", model: "Unknown", nodeCount: 1, totalGpus: 0, leasedGpus: 0 }
    ]);
  });

  it("reads a node's empty gpu allocation as none allocated", () => {
    const record = toLegacyProviderDayRecord(
      createSnapshot({ nodes: [createNode({ gpuAllocatable: 1n, gpuAllocated: null, gpus: [{ vendor: "nvidia", name: "t4" }] })] })
    );

    expect(record.gpus).toEqual([{ vendor: "nvidia", model: "t4", nodeCount: 1, totalGpus: 1, leasedGpus: 0 }]);
  });

  function createSnapshot(overrides: Partial<LegacyProviderSnapshot>): LegacyProviderSnapshot {
    return {
      owner: "akash1provider",
      hostUri: "https://provider:8443",
      checkDate: new Date("2026-03-01T12:00:00.000Z"),
      leaseCount: null,
      deploymentCount: null,
      active: NO_RESOURCES,
      pending: NO_RESOURCES,
      available: NO_RESOURCES,
      nodes: [],
      ...overrides
    };
  }

  function createNode(overrides: Partial<LegacySnapshotNode>): LegacySnapshotNode {
    return {
      gpuAllocatable: null,
      gpuAllocated: null,
      gpus: [],
      ...overrides
    };
  }
});
