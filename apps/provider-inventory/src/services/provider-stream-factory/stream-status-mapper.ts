import type {
  CPUInfo,
  GPUInfo,
  Node as SdkNode,
  ReservationsMetric,
  ResourcePair as SdkResourcePair,
  Status as ProviderStatus,
  Storage as SdkStorage
} from "@akashnetwork/provider-stream-sdk/private-types/provider.akash.v1";

import type { ClusterState, CpuInfo, GpuInfo, NodeState, RawPair, ReservedResources } from "@src/types/inventory";

interface Quantity {
  string?: string | undefined;
}

const BINARY_POW2: Record<string, number> = { Ki: 10, Mi: 20, Gi: 30, Ti: 40, Pi: 50, Ei: 60 };
const DECIMAL_POW10: Record<string, number> = { n: -9, u: -6, m: -3, "": 0, k: 3, M: 6, G: 9, T: 12, P: 15, E: 18 };
/** Kubernetes caps quantities at 2^63-1, so a longer string or a larger exponent is never a valid quantity. */
const MAX_QUANTITY_LENGTH = 64;
const MAX_ABS_EXPONENT = 30;

export function parseQuantity(q: Quantity | undefined, multiplier: bigint = 1n): bigint {
  const raw = q?.string?.trim();
  if (!raw || raw.length > MAX_QUANTITY_LENGTH) return 0n;

  const binary = /^(-?\d+(?:\.\d+)?)([KMGTPE]i)$/.exec(raw);
  if (binary) return scaleByPow2(binary[1], BINARY_POW2[binary[2]], multiplier);

  const exponent = /^(-?\d+(?:\.\d+)?)[eE](-?\d+)$/.exec(raw);
  if (exponent) {
    const pow10 = Number(exponent[2]);
    return Math.abs(pow10) > MAX_ABS_EXPONENT ? 0n : scaleByPow10(exponent[1], pow10, multiplier);
  }

  const decimal = /^(-?\d+(?:\.\d+)?)([numkMGTPE]?)$/.exec(raw);
  if (decimal) return scaleByPow10(decimal[1], DECIMAL_POW10[decimal[2]], multiplier);

  return 0n;
}

function scaleByPow2(mantissaStr: string, pow2: number, multiplier: bigint): bigint {
  const { negative, digits, fracLen } = parseMantissa(mantissaStr);
  const scaled = digits * 2n ** BigInt(pow2) * multiplier;
  const truncated = fracLen === 0 ? scaled : scaled / 10n ** BigInt(fracLen);
  return negative ? -truncated : truncated;
}

function scaleByPow10(mantissaStr: string, pow10: number, multiplier: bigint): bigint {
  const { negative, digits, fracLen } = parseMantissa(mantissaStr);
  const netExp = pow10 - fracLen;
  const scaled = netExp >= 0 ? digits * 10n ** BigInt(netExp) * multiplier : (digits * multiplier) / 10n ** BigInt(-netExp);
  return negative ? -scaled : scaled;
}

function parseMantissa(s: string): { negative: boolean; digits: bigint; fracLen: number } {
  let i = 0;
  let negative = false;
  if (s[0] === "-") {
    negative = true;
    i = 1;
  } else if (s[0] === "+") {
    i = 1;
  }
  const body = s.slice(i);
  const dot = body.indexOf(".");
  if (dot === -1) {
    return { negative, digits: BigInt(body || "0"), fracLen: 0 };
  }
  const intPart = body.slice(0, dot);
  const fracPart = body.slice(dot + 1);
  return { negative, digits: BigInt((intPart || "0") + fracPart || "0"), fracLen: fracPart.length };
}

function pairFromSdk(pair: SdkResourcePair | undefined, multiplier: bigint = 1n): RawPair {
  return {
    allocatable: parseQuantity(pair?.allocatable, multiplier),
    allocated: parseQuantity(pair?.allocated, multiplier)
  };
}

function mapGpuInfo(info: GPUInfo): GpuInfo {
  return {
    vendor: info.vendor,
    name: info.name,
    modelId: info.modelid,
    interface: info.interface,
    memorySize: info.memorySize
  };
}

function mapCpuInfo(info: CPUInfo): CpuInfo {
  return { vendor: info.vendor, model: info.model, arch: info.arch ?? "", vcores: info.vcores };
}

function mapNode(node: SdkNode): NodeState {
  const resources = node.resources;
  return {
    name: node.name,
    cpu: pairFromSdk(resources?.cpu?.quantity, 1000n),
    memory: pairFromSdk(resources?.memory?.quantity),
    ephemeralStorage: pairFromSdk(resources?.ephemeralStorage),
    gpu: {
      quantity: pairFromSdk(resources?.gpu?.quantity),
      info: (resources?.gpu?.info ?? []).map(mapGpuInfo)
    },
    storageClasses: node.capabilities?.storageClasses ?? [],
    cpus: (resources?.cpu?.info ?? []).map(mapCpuInfo)
  };
}

function mapClusterStorage(storage: SdkStorage[] | undefined): ClusterState["storage"] {
  if (!storage) return;

  const result: Exclude<ClusterState["storage"], undefined> = Object.create(null);
  for (const pool of storage) {
    const cls = pool.info?.class ?? "";
    result[cls] = { class: cls, quantity: pairFromSdk(pool.quantity) };
  }
  return result;
}

function mapReservedResources(reservations: ReservationsMetric | undefined): ReservedResources {
  const resources = reservations?.resources;
  return {
    cpuMillicores: parseQuantity(resources?.cpu, 1000n),
    memory: parseQuantity(resources?.memory),
    gpu: parseQuantity(resources?.gpu),
    ephemeralStorage: parseQuantity(resources?.ephemeralStorage),
    persistentStorage: Object.values(resources?.storage ?? {}).reduce((total, quantity) => total + parseQuantity(quantity), 0n)
  };
}

export function mapProviderStatusToClusterState(status: ProviderStatus): ClusterState {
  const inventory = status.cluster?.inventory;
  if (!inventory) return {};

  return {
    nodes: inventory.cluster?.nodes.map(mapNode),
    storage: mapClusterStorage(inventory.cluster?.storage),
    leasedIp: pairFromSdk(inventory.leasedIp),
    reclamationWindow: status.reclamationWindow ? Number(status.reclamationWindow.seconds ?? 0) : undefined,
    leaseCount: status.cluster?.leases?.active ?? 0,
    deploymentCount: status.manifest?.deployments ?? 0,
    reservations: {
      active: mapReservedResources(inventory.reservations?.active),
      pending: mapReservedResources(inventory.reservations?.pending)
    }
  };
}
