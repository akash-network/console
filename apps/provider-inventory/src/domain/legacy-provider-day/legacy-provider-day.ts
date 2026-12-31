import { summarizeProviderDay, UNKNOWN_GPU } from "@src/domain/provider-day-summary/provider-day-summary";
import type { SeenProviderDayRecord } from "@src/repositories/provider-daily-stats/provider-daily-stats.repository";
import type { GpuInfo, NodeState, RawPair, ReservedResources } from "@src/types/inventory";

export interface LegacyResources {
  /** Millicores. */
  cpu: bigint | null;
  gpu: bigint | null;
  /** Bytes. */
  memory: bigint | null;
  /** Bytes. */
  ephemeralStorage: bigint | null;
  /** Bytes. */
  persistentStorage: bigint | null;
}

export interface LegacySnapshotGpu {
  vendor: string | null;
  name: string | null;
}

export interface LegacySnapshotNode {
  gpuAllocatable: bigint | null;
  gpuAllocated: bigint | null;
  gpus: LegacySnapshotGpu[];
}

/** A provider's last successful legacy snapshot of a day, with the provider's host as the legacy provider table holds it now. */
export interface LegacyProviderSnapshot {
  owner: string;
  hostUri: string;
  checkDate: Date;
  leaseCount: number | null;
  deploymentCount: number | null;
  active: LegacyResources;
  pending: LegacyResources;
  available: LegacyResources;
  nodes: LegacySnapshotNode[];
}

/** Available resources come from the snapshot's own totals, which the legacy graphs read, rather than from its nodes, which older snapshots lack. */
/** A node's own capacity is left out because a day's available resources come from the snapshot's totals. */
const UNCOUNTED_CAPACITY: RawPair = { allocatable: 0n, allocated: 0n };

export function toLegacyProviderDayRecord(snapshot: LegacyProviderSnapshot): SeenProviderDayRecord {
  const summary = summarizeProviderDay({
    nodes: snapshot.nodes.map(toNodeState),
    reservations: { active: toReservedResources(snapshot.active), pending: toReservedResources(snapshot.pending) },
    leaseCount: snapshot.leaseCount ?? undefined,
    deploymentCount: snapshot.deploymentCount ?? undefined
  });

  return {
    owner: snapshot.owner,
    hostUri: snapshot.hostUri,
    lastSeenAt: snapshot.checkDate,
    ...summary,
    available: {
      cpu: snapshot.available.cpu ?? 0n,
      gpu: snapshot.available.gpu ?? 0n,
      memory: snapshot.available.memory ?? 0n,
      ephemeralStorage: snapshot.available.ephemeralStorage ?? 0n,
      persistentStorage: snapshot.available.persistentStorage ?? 0n
    }
  };
}

function toReservedResources(resources: LegacyResources): ReservedResources {
  return {
    cpuMillicores: resources.cpu ?? 0n,
    gpu: resources.gpu ?? 0n,
    memory: resources.memory ?? 0n,
    ephemeralStorage: resources.ephemeralStorage ?? 0n,
    persistentStorage: resources.persistentStorage ?? 0n
  };
}

function toNodeState(node: LegacySnapshotNode): NodeState {
  return {
    name: "",
    cpu: UNCOUNTED_CAPACITY,
    memory: UNCOUNTED_CAPACITY,
    ephemeralStorage: UNCOUNTED_CAPACITY,
    gpu: { quantity: { allocatable: node.gpuAllocatable ?? 0n, allocated: node.gpuAllocated ?? 0n }, info: node.gpus.map(toGpuInfo) },
    storageClasses: [],
    cpus: []
  };
}

/** The legacy GPU breakdown files a GPU entry with no vendor or name under `Unknown`, as it does a GPU node with no entries. */
function toGpuInfo(gpu: LegacySnapshotGpu): GpuInfo {
  return { vendor: gpu.vendor ?? UNKNOWN_GPU, name: gpu.name ?? UNKNOWN_GPU, modelId: "", interface: "", memorySize: "" };
}
