import { MAX_INT64 } from "@src/domain/resource-pair/resource-pair";
import type { ClusterState, NodeState, RawPair, ReservedResources } from "@src/types/inventory";

export interface ResourceTotals {
  /** Millicores. */
  cpu: bigint;
  gpu: bigint;
  /** Bytes. */
  memory: bigint;
  /** Bytes. */
  ephemeralStorage: bigint;
  /** Bytes. */
  persistentStorage: bigint;
}

export interface ProviderGpuDaySummary {
  vendor: string;
  model: string;
  nodeCount: number;
  totalGpus: number;
  leasedGpus: number;
}

export interface ProviderDaySummary {
  active: ResourceTotals;
  pending: ResourceTotals;
  available: ResourceTotals;
  leaseCount: number;
  deploymentCount: number;
  nodeCount: number;
  gpuNodeCount: number;
  gpus: ProviderGpuDaySummary[];
}

/** The legacy indexer files GPU nodes reporting no GPU details under this vendor and model. */
export const UNKNOWN_GPU = "Unknown";

const MAX_INT32 = 2 ** 31 - 1;

export function summarizeProviderDay(cluster: ClusterState): ProviderDaySummary {
  const nodes = cluster.nodes ?? [];
  const gpuNodes = nodes.filter(hasGpus);

  return {
    active: toResourceTotals(cluster.reservations?.active),
    pending: toResourceTotals(cluster.reservations?.pending),
    available: sumAvailable(nodes, cluster.storage),
    leaseCount: cluster.leaseCount ?? 0,
    deploymentCount: cluster.deploymentCount ?? 0,
    nodeCount: nodes.length,
    gpuNodeCount: gpuNodes.length,
    gpus: summarizeGpus(gpuNodes)
  };
}

/** Provider-reported quantities are only bounded at 64 characters and lease counts are uint32, so a summary can exceed the bigint and integer columns it is stored in. */
export function fitsDailyStatsColumns(summary: ProviderDaySummary): boolean {
  const amounts = [summary.active, summary.pending, summary.available].flatMap(totals => Object.values(totals));
  const counts = [
    summary.leaseCount,
    summary.deploymentCount,
    summary.nodeCount,
    summary.gpuNodeCount,
    ...summary.gpus.flatMap(gpu => [gpu.nodeCount, gpu.totalGpus])
  ];

  return amounts.every(fitsBigintColumn) && counts.every(fitsIntegerColumn) && summary.gpus.every(gpu => fitsDoubleColumn(gpu.leasedGpus));
}

function fitsBigintColumn(amount: bigint): boolean {
  return amount >= 0n && amount <= MAX_INT64;
}

function fitsIntegerColumn(count: number): boolean {
  return Number.isInteger(count) && count >= 0 && count <= MAX_INT32;
}

function fitsDoubleColumn(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

function toResourceTotals(reserved: ReservedResources | undefined): ResourceTotals {
  return {
    cpu: toBigInt(reserved?.cpuMillicores),
    gpu: toBigInt(reserved?.gpu),
    memory: toBigInt(reserved?.memory),
    ephemeralStorage: toBigInt(reserved?.ephemeralStorage),
    persistentStorage: toBigInt(reserved?.persistentStorage)
  };
}

/** Unlike `availableCapacity`, a node reporting unlimited (-1) capacity adds nothing, matching the legacy indexer's sums. */
function sumAvailable(nodes: NodeState[], storage: ClusterState["storage"]): ResourceTotals {
  return {
    cpu: sumFree(nodes.map(node => node.cpu)),
    gpu: sumFree(nodes.map(node => node.gpu.quantity)),
    memory: sumFree(nodes.map(node => node.memory)),
    ephemeralStorage: sumFree(nodes.map(node => node.ephemeralStorage)),
    persistentStorage: sumFree(Object.values(storage ?? {}).map(pool => pool.quantity))
  };
}

function sumFree(pairs: RawPair[]): bigint {
  return pairs.reduce((total, pair) => {
    const free = toBigInt(pair.allocatable) - toBigInt(pair.allocated);
    return free > 0n ? total + free : total;
  }, 0n);
}

function hasGpus(node: NodeState): boolean {
  return toBigInt(node.gpu.quantity.allocatable) > 0n;
}

function summarizeGpus(gpuNodes: NodeState[]): ProviderGpuDaySummary[] {
  const byModel = new Map<string, ProviderGpuDaySummary>();

  for (const node of gpuNodes) {
    const allocatedPerEntry = Number(node.gpu.quantity.allocated) / Math.max(node.gpu.info.length, 1);
    const entryCounts = countEntriesByModel(node);

    for (const [key, { vendor, model, entries }] of entryCounts) {
      const summary = byModel.get(key) ?? { vendor, model, nodeCount: 0, totalGpus: 0, leasedGpus: 0 };
      summary.nodeCount += 1;
      summary.totalGpus += entries;
      summary.leasedGpus += allocatedPerEntry * entries;
      byModel.set(key, summary);
    }
  }

  return [...byModel.values()].sort((a, b) => a.vendor.localeCompare(b.vendor) || a.model.localeCompare(b.model));
}

function countEntriesByModel(node: NodeState): Map<string, { vendor: string; model: string; entries: number }> {
  const counts = new Map<string, { vendor: string; model: string; entries: number }>();

  if (node.gpu.info.length === 0) {
    counts.set(modelKey(UNKNOWN_GPU, UNKNOWN_GPU), { vendor: UNKNOWN_GPU, model: UNKNOWN_GPU, entries: 0 });
    return counts;
  }

  for (const gpu of node.gpu.info) {
    const key = modelKey(gpu.vendor, gpu.name);
    const count = counts.get(key) ?? { vendor: gpu.vendor, model: gpu.name, entries: 0 };
    count.entries += 1;
    counts.set(key, count);
  }

  return counts;
}

function modelKey(vendor: string, model: string): string {
  return JSON.stringify([vendor, model]);
}

function toBigInt(value: number | bigint | undefined): bigint {
  return BigInt(value ?? 0);
}
