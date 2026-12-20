import { z } from "zod";

export const PROVIDER_RESOURCES = ["cpu", "gpu", "memory", "ephemeralStorage", "persistentStorage"] as const;

export type ProviderResource = (typeof PROVIDER_RESOURCES)[number];

export type ResourceTotals = Record<ProviderResource, number>;

export const UPTIME_WINDOWS = ["uptime1d", "uptime7d", "uptime30d"] as const;

export type ProviderUptime = Record<(typeof UPTIME_WINDOWS)[number], number | null>;

export interface NormalizedProvider {
  owner: string;
  hostUri: string;
  isOnline: boolean;
  akashVersion: string | null;
  cosmosSdkVersion: string | null;
  ipCountryCode: string | null;
  ipRegionCode: string | null;
  ipLat: number | null;
  ipLon: number | null;
  gpuModels: string[];
  capacity: ResourceTotals | null;
}

export interface LegacyProvider extends NormalizedProvider {
  uptime: ProviderUptime;
}

export interface NetworkCapacity {
  activeProviderCount: number;
  totals: ResourceTotals;
}

const UsageSchema = z.object({ active: z.number(), pending: z.number(), available: z.number() });

const LegacyCoordinateSchema = z.union([z.string(), z.number()]).nullish();

const LegacyProviderSchema = z.object({
  owner: z.string(),
  hostUri: z.string(),
  isOnline: z.boolean(),
  isValidVersion: z.boolean(),
  akashVersion: z.string().nullish(),
  cosmosSdkVersion: z.string().nullish(),
  ipRegionCode: z.string().nullish(),
  ipCountryCode: z.string().nullish(),
  ipLat: LegacyCoordinateSchema,
  ipLon: LegacyCoordinateSchema,
  uptime1d: z.number().nullish(),
  uptime7d: z.number().nullish(),
  uptime30d: z.number().nullish(),
  stats: z.object({
    cpu: UsageSchema,
    gpu: UsageSchema,
    memory: UsageSchema,
    storage: z.object({ ephemeral: UsageSchema, persistent: UsageSchema })
  }),
  gpuModels: z.array(z.object({ vendor: z.string(), model: z.string(), ram: z.string(), interface: z.string() }))
});

const InventoryProviderSchema = z.object({
  owner: z.string(),
  hostUri: z.string(),
  isOnline: z.boolean(),
  akashVersion: z.string().nullable(),
  cosmosSdkVersion: z.string().nullable(),
  ipRegionCode: z.string().nullable(),
  ipCountryCode: z.string().nullable(),
  ipLat: z.number().nullable(),
  ipLon: z.number().nullable(),
  stats: z.object({
    cpu: UsageSchema,
    gpu: UsageSchema,
    memory: UsageSchema,
    ephemeralStorage: UsageSchema,
    persistentStorage: UsageSchema
  }),
  nodes: z.array(z.object({ gpus: z.array(z.object({ vendor: z.string(), name: z.string(), memorySize: z.string(), interface: z.string() })) }))
});

const TotalSchema = z.object({ total: z.number() });

const NetworkCapacitySchema = z.object({
  activeProviderCount: z.number(),
  resources: z.object({
    cpu: TotalSchema,
    gpu: TotalSchema,
    memory: TotalSchema,
    storage: z.object({ ephemeral: TotalSchema, persistent: TotalSchema })
  })
});

const InventoryUptimesSchema = z.object({
  providers: z.array(z.object({ owner: z.string(), uptime1d: z.number().nullable(), uptime7d: z.number().nullable(), uptime30d: z.number().nullable() }))
});

type Usage = z.infer<typeof UsageSchema>;

export function normalizeLegacyProviders(body: unknown): LegacyProvider[] {
  return z
    .array(LegacyProviderSchema)
    .parse(body)
    .map(provider => ({
      owner: provider.owner,
      hostUri: provider.hostUri.trim(),
      isOnline: provider.isOnline,
      akashVersion: normalizeVersion(provider.akashVersion),
      cosmosSdkVersion: normalizeVersion(provider.cosmosSdkVersion),
      ipCountryCode: blankAsNull(provider.ipCountryCode),
      ipRegionCode: blankAsNull(provider.ipRegionCode),
      ipLat: toCoordinate(provider.ipLat),
      ipLon: toCoordinate(provider.ipLon),
      gpuModels: distinctSorted(provider.gpuModels.map(gpu => gpuModelKey(gpu.vendor, gpu.model, gpu.ram, gpu.interface))),
      capacity: provider.isValidVersion
        ? {
            cpu: total(provider.stats.cpu),
            gpu: total(provider.stats.gpu),
            memory: total(provider.stats.memory),
            ephemeralStorage: total(provider.stats.storage.ephemeral),
            persistentStorage: total(provider.stats.storage.persistent)
          }
        : null,
      uptime: { uptime1d: provider.uptime1d ?? null, uptime7d: provider.uptime7d ?? null, uptime30d: provider.uptime30d ?? null }
    }));
}

export function normalizeInventoryProviders(body: unknown): NormalizedProvider[] {
  return z
    .object({ data: z.array(InventoryProviderSchema) })
    .parse(body)
    .data.map(provider => ({
      owner: provider.owner,
      hostUri: provider.hostUri.trim(),
      isOnline: provider.isOnline,
      akashVersion: normalizeVersion(provider.akashVersion),
      cosmosSdkVersion: normalizeVersion(provider.cosmosSdkVersion),
      ipCountryCode: blankAsNull(provider.ipCountryCode),
      ipRegionCode: blankAsNull(provider.ipRegionCode),
      ipLat: provider.ipLat,
      ipLon: provider.ipLon,
      gpuModels: distinctSorted(provider.nodes.flatMap(node => node.gpus.map(gpu => gpuModelKey(gpu.vendor, gpu.name, gpu.memorySize, gpu.interface)))),
      capacity: {
        cpu: total(provider.stats.cpu),
        gpu: total(provider.stats.gpu),
        memory: total(provider.stats.memory),
        ephemeralStorage: total(provider.stats.ephemeralStorage),
        persistentStorage: total(provider.stats.persistentStorage)
      }
    }));
}

/** Both APIs serve the network capacity in the same shape; only the per-resource totals are compared, since active and pending move between the two samples. */
export function normalizeNetworkCapacity(body: unknown): NetworkCapacity {
  const { activeProviderCount, resources } = NetworkCapacitySchema.parse(body);
  return {
    activeProviderCount,
    totals: {
      cpu: resources.cpu.total,
      gpu: resources.gpu.total,
      memory: resources.memory.total,
      ephemeralStorage: resources.storage.ephemeral.total,
      persistentStorage: resources.storage.persistent.total
    }
  };
}

export function normalizeInventoryUptimes(body: unknown): Map<string, ProviderUptime> {
  return new Map(InventoryUptimesSchema.parse(body).providers.map(({ owner, ...uptime }) => [owner, uptime]));
}

/** Keeps one provider per host URI like the legacy list does: an online provider wins, then the owner the legacy list kept for that host, then the first listed. */
export function dedupeByHostUri(providers: NormalizedProvider[], legacyOwnerByHost: ReadonlyMap<string, string>): NormalizedProvider[] {
  const byHost = new Map<string, NormalizedProvider>();
  for (const provider of providers) {
    const existing = byHost.get(provider.hostUri);
    if (!existing || isPreferredForHost(provider, existing, legacyOwnerByHost.get(provider.hostUri))) byHost.set(provider.hostUri, provider);
  }
  return [...byHost.values()];
}

/** The legacy indexer stores the version string the provider reports, provider-inventory stores it parsed as semver without the `v` prefix. */
export function normalizeVersion(version: string | null | undefined): string | null {
  const trimmed = version?.trim().replace(/^v/, "");
  return trimmed || null;
}

function isPreferredForHost(candidate: NormalizedProvider, existing: NormalizedProvider, legacyOwner: string | undefined): boolean {
  if (candidate.isOnline !== existing.isOnline) return candidate.isOnline;
  return candidate.owner === legacyOwner;
}

function toCoordinate(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) return null;
  const coordinate = Number(value);
  return Number.isFinite(coordinate) ? coordinate : null;
}

function total(usage: Usage): number {
  return usage.active + usage.pending + usage.available;
}

function gpuModelKey(...parts: [vendor: string, model: string, memory: string, gpuInterface: string]): string {
  return parts.map(part => part.trim()).join("/");
}

function blankAsNull(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

function distinctSorted(values: string[]): string[] {
  return [...new Set(values)].sort();
}
