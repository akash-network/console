import type { Provider, ProviderSnapshot } from "@akashnetwork/database/dbSchemas/akash";

import type { ProviderState, ProviderUptime } from "@src/provider/services/provider-inventory-state-http/provider-inventory-state-http.service";
import type { NodeWithCpus } from "@src/utils/cpu-model/cpu-model";

export interface ResourceUsage {
  active: number;
  pending: number;
  available: number;
}

export interface ProviderResources {
  cpu: ResourceUsage;
  gpu: ResourceUsage;
  memory: ResourceUsage;
  ephemeralStorage: ResourceUsage;
  persistentStorage: ResourceUsage;
}

export interface ProviderStatusNode extends NodeWithCpus {
  gpus: { vendor: string; name: string; memorySize: string; interface: string }[];
}

/** What the chain does not know about a provider: liveness, versions, location, uptime and capacity. */
export interface ProviderStatus {
  isOnline: boolean;
  lastCheckDate: Date | null;
  lastOnlineDate: Date | null;
  cosmosSdkVersion: string | null;
  akashVersion: string | null;
  ipRegion: string | null;
  ipRegionCode: string | null;
  ipCountry: string | null;
  ipCountryCode: string | null;
  ipLat: string | null;
  ipLon: string | null;
  uptime1d: number | null;
  uptime7d: number | null;
  uptime30d: number | null;
  leaseCount: number | null | undefined;
  deploymentCount: number | null | undefined;
  resources: ProviderResources | null;
  nodes: ProviderStatusNode[];
}

export function fromLegacySnapshot(provider: Provider, snapshot: ProviderSnapshot | null | undefined): ProviderStatus {
  return {
    isOnline: !!provider.isOnline,
    lastCheckDate: provider.lastCheckDate ?? null,
    lastOnlineDate: snapshot?.checkDate ?? null,
    cosmosSdkVersion: provider.cosmosSdkVersion ?? null,
    akashVersion: provider.akashVersion ?? null,
    ipRegion: provider.ipRegion ?? null,
    ipRegionCode: provider.ipRegionCode ?? null,
    ipCountry: provider.ipCountry ?? null,
    ipCountryCode: provider.ipCountryCode ?? null,
    ipLat: provider.ipLat ?? null,
    ipLon: provider.ipLon ?? null,
    uptime1d: provider.uptime1d ?? null,
    uptime7d: provider.uptime7d ?? null,
    uptime30d: provider.uptime30d ?? null,
    leaseCount: snapshot?.leaseCount,
    deploymentCount: snapshot?.deploymentCount,
    resources: snapshot ? toLegacyResources(snapshot) : null,
    nodes: snapshot?.nodes ?? []
  };
}

function toLegacyResources(snapshot: ProviderSnapshot): ProviderResources {
  return {
    cpu: { active: snapshot.activeCPU ?? 0, pending: snapshot.pendingCPU ?? 0, available: snapshot.availableCPU ?? 0 },
    gpu: { active: snapshot.activeGPU ?? 0, pending: snapshot.pendingGPU ?? 0, available: snapshot.availableGPU ?? 0 },
    memory: { active: snapshot.activeMemory ?? 0, pending: snapshot.pendingMemory ?? 0, available: snapshot.availableMemory ?? 0 },
    ephemeralStorage: {
      active: snapshot.activeEphemeralStorage ?? 0,
      pending: snapshot.pendingEphemeralStorage ?? 0,
      available: snapshot.availableEphemeralStorage ?? 0
    },
    persistentStorage: {
      active: snapshot.activePersistentStorage ?? 0,
      pending: snapshot.pendingPersistentStorage ?? 0,
      available: snapshot.availablePersistentStorage ?? 0
    }
  };
}

/** A provider the inventory does not track reads like one the legacy indexer never reached: offline, with nothing known about it. */
export function fromProviderInventory(state: ProviderState | undefined, uptime: ProviderUptime | undefined): ProviderStatus {
  const lastSeenAt = state?.lastSeenAt ? new Date(state.lastSeenAt) : null;

  return {
    isOnline: state?.isOnline ?? false,
    lastCheckDate: lastSeenAt,
    lastOnlineDate: lastSeenAt,
    cosmosSdkVersion: state?.cosmosSdkVersion ?? null,
    akashVersion: state?.akashVersion ?? null,
    ipRegion: state?.ipRegion ?? null,
    ipRegionCode: state?.ipRegionCode ?? null,
    ipCountry: state?.ipCountry ?? null,
    ipCountryCode: state?.ipCountryCode ?? null,
    ipLat: toCoordinate(state?.ipLat),
    ipLon: toCoordinate(state?.ipLon),
    uptime1d: uptime?.uptime1d ?? null,
    uptime7d: uptime?.uptime7d ?? null,
    uptime30d: uptime?.uptime30d ?? null,
    leaseCount: state?.leaseCount,
    deploymentCount: state?.deploymentCount,
    resources: state?.stats ?? null,
    nodes: state?.nodes ?? []
  };
}

function toCoordinate(value: number | null | undefined): string | null {
  return typeof value === "number" ? String(value) : null;
}
