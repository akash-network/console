import type { ClusterState, CpuInfo, GpuInfo, NodeState, RawPair } from "@src/types/inventory";

const MAX_SAFE_QUANTITY = BigInt(Number.MAX_SAFE_INTEGER);

export interface ResourceUsage {
  active: number;
  pending: number;
  available: number;
}

export interface ResourceStats {
  cpu: ResourceUsage;
  gpu: ResourceUsage;
  memory: ResourceUsage;
  ephemeralStorage: ResourceUsage;
  persistentStorage: ResourceUsage;
}

export interface NodeGpu {
  vendor: string;
  name: string;
  modelId: string;
  interface: string;
  memorySize: string;
}

export interface NodeCpu {
  vendor: string;
  model: string;
  vcores: number | null;
  arch: string | null;
}

export interface ProviderNode {
  name: string;
  cpuAllocatable: number;
  cpuAllocated: number;
  memoryAllocatable: number;
  memoryAllocated: number;
  ephemeralStorageAllocatable: number;
  ephemeralStorageAllocated: number;
  gpuAllocatable: number;
  gpuAllocated: number;
  storageClasses: string[];
  capabilitiesStorageHDD: boolean;
  capabilitiesStorageSSD: boolean;
  capabilitiesStorageNVME: boolean;
  gpus: NodeGpu[];
  cpus: NodeCpu[];
}

export interface ClusterSummary {
  stats: ResourceStats;
  leaseCount: number | null;
  deploymentCount: number | null;
  nodes: ProviderNode[];
}

export interface NetworkCapacity {
  activeProviderCount: number;
  nodeCount: number;
  resources: {
    cpu: ResourceTotals;
    gpu: ResourceTotals;
    memory: ResourceTotals;
    storage: { ephemeral: ResourceTotals; persistent: ResourceTotals; total: ResourceTotals };
  };
}

export interface ResourceTotals extends ResourceUsage {
  total: number;
}

const STORAGE_CLASS_HDD = "beta1";
const STORAGE_CLASS_SSD = "beta2";
const STORAGE_CLASS_NVME = "beta3";

/** Stream quantities are unbounded bigints from untrusted providers, so they are clamped to what a JSON number carries exactly. */
export function toSafeQuantity(value: unknown): number {
  const quantity = toBigInt(value);
  if (quantity <= 0n) return 0;
  return quantity >= MAX_SAFE_QUANTITY ? Number.MAX_SAFE_INTEGER : Number(quantity);
}

export function addQuantities(quantities: number[]): number {
  return Math.min(
    Number.MAX_SAFE_INTEGER,
    quantities.reduce((total, quantity) => total + quantity, 0)
  );
}

/** Matches the legacy snapshot: a negative difference, including the -1 unlimited sentinel, counts as nothing free. */
export function freeQuantity(pair: RawPair | undefined): number {
  return toSafeQuantity(toBigInt(pair?.allocatable) - toBigInt(pair?.allocated));
}

export function summarizeCluster(cluster: ClusterState): ClusterSummary {
  const nodes = cluster.nodes ?? [];
  const pools = Object.values(cluster.storage ?? {});
  const active = cluster.reservations?.active;
  const pending = cluster.reservations?.pending;

  return {
    stats: {
      cpu: usage(
        active?.cpuMillicores,
        pending?.cpuMillicores,
        nodes.map(node => freeQuantity(node.cpu))
      ),
      gpu: usage(
        active?.gpu,
        pending?.gpu,
        nodes.map(node => freeQuantity(node.gpu?.quantity))
      ),
      memory: usage(
        active?.memory,
        pending?.memory,
        nodes.map(node => freeQuantity(node.memory))
      ),
      ephemeralStorage: usage(
        active?.ephemeralStorage,
        pending?.ephemeralStorage,
        nodes.map(node => freeQuantity(node.ephemeralStorage))
      ),
      persistentStorage: usage(
        active?.persistentStorage,
        pending?.persistentStorage,
        pools.map(pool => freeQuantity(pool.quantity))
      )
    },
    leaseCount: toOptionalCount(cluster.leaseCount),
    deploymentCount: toOptionalCount(cluster.deploymentCount),
    nodes: nodes.map(toProviderNode)
  };
}

export function sumNetworkCapacity(clusters: ClusterState[]): NetworkCapacity {
  const summaries = clusters.map(summarizeCluster);
  const statsOf = (pick: (stats: ResourceStats) => ResourceUsage) => totals(summaries.map(summary => pick(summary.stats)));
  const ephemeral = statsOf(stats => stats.ephemeralStorage);
  const persistent = statsOf(stats => stats.persistentStorage);

  return {
    activeProviderCount: clusters.length,
    nodeCount: summaries.reduce((count, summary) => count + summary.nodes.length, 0),
    resources: {
      cpu: statsOf(stats => stats.cpu),
      gpu: statsOf(stats => stats.gpu),
      memory: statsOf(stats => stats.memory),
      storage: { ephemeral, persistent, total: totals([ephemeral, persistent]) }
    }
  };
}

function usage(active: unknown, pending: unknown, free: number[]): ResourceUsage {
  return { active: toSafeQuantity(active), pending: toSafeQuantity(pending), available: addQuantities(free) };
}

function totals(usages: ResourceUsage[]): ResourceTotals {
  const active = addQuantities(usages.map(item => item.active));
  const pending = addQuantities(usages.map(item => item.pending));
  const available = addQuantities(usages.map(item => item.available));

  return { active, pending, available, total: addQuantities([active, pending, available]) };
}

function toProviderNode(node: NodeState): ProviderNode {
  const storageClasses = node.storageClasses ?? [];

  return {
    name: node.name,
    cpuAllocatable: toSafeQuantity(node.cpu?.allocatable),
    cpuAllocated: toSafeQuantity(node.cpu?.allocated),
    memoryAllocatable: toSafeQuantity(node.memory?.allocatable),
    memoryAllocated: toSafeQuantity(node.memory?.allocated),
    ephemeralStorageAllocatable: toSafeQuantity(node.ephemeralStorage?.allocatable),
    ephemeralStorageAllocated: toSafeQuantity(node.ephemeralStorage?.allocated),
    gpuAllocatable: toSafeQuantity(node.gpu?.quantity?.allocatable),
    gpuAllocated: toSafeQuantity(node.gpu?.quantity?.allocated),
    storageClasses,
    capabilitiesStorageHDD: storageClasses.includes(STORAGE_CLASS_HDD),
    capabilitiesStorageSSD: storageClasses.includes(STORAGE_CLASS_SSD),
    capabilitiesStorageNVME: storageClasses.includes(STORAGE_CLASS_NVME),
    gpus: (node.gpu?.info ?? []).map(toNodeGpu),
    cpus: (node.cpus ?? []).map(toNodeCpu)
  };
}

function toNodeGpu(gpu: GpuInfo): NodeGpu {
  return { vendor: gpu.vendor, name: gpu.name, modelId: gpu.modelId, interface: gpu.interface, memorySize: gpu.memorySize };
}

function toNodeCpu(cpu: CpuInfo): NodeCpu {
  return { vendor: cpu.vendor, model: cpu.model, vcores: cpu.vcores === undefined ? null : toSafeQuantity(cpu.vcores), arch: cpu.arch || null };
}

function toOptionalCount(value: number | undefined): number | null {
  return value === undefined ? null : toSafeQuantity(value);
}

function toBigInt(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
  return 0n;
}
