import type { ProviderVerificationFailure, ProviderVerificationSummary } from "@akashnetwork/provider-verification";

import type { DailyDowntimeRow } from "@src/repositories/provider-incident/provider-incident.repository";
import type { CpuArch } from "../mappers/cpu-attribute-parser/cpu-attribute-parser";
import type { ParsedGPUAttributes } from "../mappers/gpu-attribute-parser/gpu-attribute-parser";
import type { ParsedStorageAttributes } from "../mappers/storage-attribute-parser/storage-attribute-parser";

export type RawPair = { allocatable: number | bigint; allocated: number | bigint };

export interface GpuInfo {
  vendor: string;
  name: string;
  modelId: string;
  interface: string;
  memorySize: string;
}

export interface CpuInfo {
  vendor: string;
  model: string;
  /** Empty on nodes running an inventory operator that predates architecture reporting. */
  arch: string;
  /** Absent on inventory stored before the vcore count was kept. */
  vcores?: number;
}

export interface NodeState {
  name: string;
  cpu: RawPair;
  memory: RawPair;
  ephemeralStorage: RawPair;
  gpu: { quantity: RawPair; info: GpuInfo[] };
  storageClasses: string[];
  cpus: CpuInfo[];
}

export interface ReservedResources {
  cpuMillicores: number | bigint;
  memory: number | bigint;
  gpu: number | bigint;
  ephemeralStorage: number | bigint;
  persistentStorage: number | bigint;
}

export interface ClusterState {
  nodes?: NodeState[];
  storage?: Record<string, { class: string; quantity: RawPair }>;
  leasedIp?: RawPair;
  reclamationWindow?: number;
  leaseCount?: number;
  deploymentCount?: number;
  reservations?: { active: ReservedResources; pending: ReservedResources };
}

export interface RequestedStorage {
  name: string;
  quantity: bigint;
  attributes: ParsedStorageAttributes;
  /** The volume's attributes as sent, which a bidding provider must advertise together under one `capabilities/storage/<group>/` prefix. */
  capabilities: ResourceAttribute[];
}

export interface ResourceAttribute {
  key: string;
  value: string;
}

export interface RequestedResources {
  cpu: { units: bigint; arch: CpuArch | null };
  gpu: {
    units: bigint;
    attributes: ParsedGPUAttributes[];
    /** The order's GPU attributes as sent, which a bidding provider must advertise verbatim under `capabilities/gpu/`. */
    capabilities: ResourceAttribute[];
  };
  memory: { quantity: bigint };
  storage: RequestedStorage[];
  endpoints: Array<{
    kind: string;
    sequenceNumber: number;
  }>;
}

export interface RequestedResourceUnit {
  id: number;
  resources: RequestedResources;
  count: number;
}

export interface MatchResult {
  matched: boolean;
  error?: "INSUFFICIENT_CAPACITY" | "GROUP_RESOURCE_MISMATCH";
}

export interface BidScreeningResult {
  owner: string;
  hostUri: string;
  isAudited: boolean;
  createdAt: string;
  location: string | null;
  organization: string | null;
  availableGpus: number;
  incidents: Omit<DailyDowntimeRow, "provider">[];
  verification?:
    | { outcome: "pass"; summary: ProviderVerificationSummary }
    | {
        outcome: "not_evaluated";
        incompleteFacts: Array<"params" | "attestations" | "graces" | "snapshot" | "module_inactive">;
        summary: ProviderVerificationSummary;
      };
}

export interface BidScreeningExclusion {
  owner: string;
  firstFailure: ProviderVerificationFailure;
  failures: ProviderVerificationFailure[];
  summary: ProviderVerificationSummary;
}

export interface BidScreeningSelection {
  providers: BidScreeningResult[];
  exclusions?: BidScreeningExclusion[];
}

export type ToJSON<T> = T extends Uint8Array ? bigint : T extends object ? { -readonly [K in keyof T]: ToJSON<Exclude<T[K], undefined>> } : T;
