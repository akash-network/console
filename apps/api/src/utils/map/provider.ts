import type { Provider } from "@akashnetwork/database/dbSchemas/akash";
import type { ProviderAttributesSchema } from "@akashnetwork/http-sdk";
import semver from "semver";

import type { Auditor } from "@src/provider/http-schemas/auditor.schema";
import type { ProviderList, StatsItem } from "@src/types/provider";
import { describeProviderCpus } from "@src/utils/cpu-model/cpu-model";
import type { ProviderResources, ProviderStatus, ProviderStatusNode } from "@src/utils/map/provider-status";

export const mapProviderToList = (
  provider: Provider,
  providerAttributeSchema: ProviderAttributesSchema,
  auditors: Array<Auditor>,
  status: ProviderStatus
): ProviderList => {
  const isValidSdkVersion = status.cosmosSdkVersion ? semver.gte(status.cosmosSdkVersion, "v0.45.9") : false;
  const name = status.isOnline ? new URL(provider.hostUri).hostname : null;
  const gpuModels = getDistinctGpuModelsFromNodes(status.nodes);
  const storage = {
    ephemeral: buildStatsItem("ephemeralStorage", status.resources, isValidSdkVersion),
    persistent: buildStatsItem("persistentStorage", status.resources, isValidSdkVersion)
  };
  const stats: ProviderList["stats"] = {
    cpu: buildStatsItem("cpu", status.resources, isValidSdkVersion),
    gpu: buildStatsItem("gpu", status.resources, isValidSdkVersion),
    memory: buildStatsItem("memory", status.resources, isValidSdkVersion),
    storage: {
      ...storage,
      total: {
        active: storage.ephemeral.active + storage.persistent.active,
        available: storage.ephemeral.available + storage.persistent.available,
        pending: storage.ephemeral.pending + storage.persistent.pending,
        total: storage.ephemeral.total + storage.persistent.total
      }
    }
  };

  const auditorSet = new Set(auditors.map(a => a.address));

  const signatureIndex = new Map<string, string[]>();
  for (const sig of provider.providerAttributeSignatures) {
    const key = `${sig.key}|${sig.value}`;
    if (!signatureIndex.has(key)) {
      signatureIndex.set(key, []);
    }
    signatureIndex.get(key)!.push(sig.auditor);
  }

  const attrMap = buildAttributeMap(provider);

  return {
    owner: provider.owner,
    name: name,
    hostUri: provider.hostUri,
    createdHeight: provider.createdHeight,
    email: provider.email || attrMap.get(providerAttributeSchema["email"].key) || null,
    website: provider.website || attrMap.get(providerAttributeSchema["website"].key) || null,
    lastCheckDate: status.lastCheckDate,
    deploymentCount: status.deploymentCount,
    leaseCount: status.leaseCount,
    cosmosSdkVersion: status.cosmosSdkVersion!,
    akashVersion: status.akashVersion!,
    ipRegion: status.ipRegion || null,
    ipRegionCode: status.ipRegionCode || null,
    ipCountry: status.ipCountry || null,
    ipCountryCode: status.ipCountryCode || null,
    ipLat: status.ipLat || null,
    ipLon: status.ipLon || null,
    stats,
    gpuModels: gpuModels,
    ...describeProviderCpus(status.nodes),
    uptime1d: status.uptime1d || null,
    uptime7d: status.uptime7d || null,
    uptime30d: status.uptime30d || null,
    isValidVersion: isValidSdkVersion,
    isOnline: status.isOnline,
    lastOnlineDate: status.lastOnlineDate,
    isAudited: provider.providerAttributeSignatures.some(a => auditorSet.has(a.auditor)),
    attributes: provider.providerAttributes.map(attr => ({
      key: attr.key,
      value: attr.value,
      auditedBy: signatureIndex.get(`${attr.key}|${attr.value}`) || []
    })),

    host: getStringAttribute("host", attrMap, providerAttributeSchema),
    organization: getStringAttribute("organization", attrMap, providerAttributeSchema),
    statusPage: getStringAttribute("status-page", attrMap, providerAttributeSchema),
    locationRegion: getStringAttribute("location-region", attrMap, providerAttributeSchema),
    country: getStringAttribute("country", attrMap, providerAttributeSchema),
    city: getStringAttribute("city", attrMap, providerAttributeSchema),
    timezone: getStringAttribute("timezone", attrMap, providerAttributeSchema),
    locationType: getStringAttribute("location-type", attrMap, providerAttributeSchema),
    hostingProvider: getStringAttribute("hosting-provider", attrMap, providerAttributeSchema),
    hardwareCpu: getStringAttribute("hardware-cpu", attrMap, providerAttributeSchema),
    hardwareCpuArch: getStringAttribute("hardware-cpu-arch", attrMap, providerAttributeSchema),
    hardwareGpuVendor: getStringAttribute("hardware-gpu", attrMap, providerAttributeSchema),
    hardwareGpuModels: getStringArrayAttribute("hardware-gpu-model", provider, providerAttributeSchema),
    hardwareDisk: getStringArrayAttribute("hardware-disk", provider, providerAttributeSchema),
    featPersistentStorage: getBooleanAttribute("feat-persistent-storage", attrMap, providerAttributeSchema),
    featPersistentStorageType: getStringArrayAttribute("feat-persistent-storage-type", provider, providerAttributeSchema),
    hardwareMemory: getStringAttribute("hardware-memory", attrMap, providerAttributeSchema),
    networkProvider: getStringAttribute("network-provider", attrMap, providerAttributeSchema),
    networkSpeedDown: getNumberAttribute("network-speed-down", attrMap, providerAttributeSchema),
    networkSpeedUp: getNumberAttribute("network-speed-up", attrMap, providerAttributeSchema),
    tier: getStringAttribute("tier", attrMap, providerAttributeSchema),
    featEndpointCustomDomain: getBooleanAttribute("feat-endpoint-custom-domain", attrMap, providerAttributeSchema),
    workloadSupportChia: getBooleanAttribute("workload-support-chia", attrMap, providerAttributeSchema),
    workloadSupportChiaCapabilities: getStringArrayAttribute("workload-support-chia-capabilities", provider, providerAttributeSchema),
    featEndpointIp: getBooleanAttribute("feat-endpoint-ip", attrMap, providerAttributeSchema),
    verification: null
  };
};

function buildAttributeMap(provider: Provider): Map<string, string> {
  const map = new Map<string, string>();
  for (const attr of provider.providerAttributes) {
    const existing = map.get(attr.key);
    if (existing) {
      map.set(attr.key, `${existing},${attr.value}`);
    } else {
      map.set(attr.key, attr.value);
    }
  }
  return map;
}

function getStringAttribute(key: keyof ProviderAttributesSchema, attrMap: Map<string, string>, schema: ProviderAttributesSchema): string | null {
  const schemaKey = schema[key].key;
  return attrMap.get(schemaKey) || null;
}

function getBooleanAttribute(key: keyof ProviderAttributesSchema, attrMap: Map<string, string>, schema: ProviderAttributesSchema): boolean {
  const schemaKey = schema[key].key;
  const value = attrMap.get(schemaKey);
  return value === "true";
}

function getNumberAttribute(key: keyof ProviderAttributesSchema, attrMap: Map<string, string>, schema: ProviderAttributesSchema): number {
  const schemaKey = schema[key].key;
  const value = attrMap.get(schemaKey);
  return value ? parseFloat(value) : 0;
}

function buildStatsItem(resource: keyof ProviderResources, resources: ProviderResources | null, isValidSdkVersion: boolean): StatsItem {
  const usage = resources?.[resource];

  if (!isValidSdkVersion) {
    return {
      active: usage?.active || 0,
      available: 0,
      pending: 0,
      total: 0
    };
  }

  const item: StatsItem = {
    active: usage?.active || 0,
    available: usage?.available || 0,
    pending: usage?.pending || 0,
    total: 0
  };

  item.total = item.active + item.available + item.pending;

  return item;
}

function getDistinctGpuModelsFromNodes(nodes: ProviderStatusNode[]) {
  const gpuModels = nodes
    .flatMap(x => x.gpus)
    .map(x => ({
      vendor: x.vendor,
      model: x.name,
      ram: x.memorySize,
      interface: x.interface
    }));

  const seen = new Set<string>();
  return gpuModels.filter(gpu => {
    const key = `${gpu.vendor}|${gpu.model}|${gpu.ram}|${gpu.interface}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export const getProviderAttributeValue = <TKey extends keyof ProviderAttributesSchema>(
  key: TKey,
  provider: Provider,
  providerAttributeSchema: ProviderAttributesSchema
): string | string[] | boolean | number | null => {
  const _key = providerAttributeSchema[key].key;
  const possibleValues = providerAttributeSchema[key].values;

  switch (providerAttributeSchema[key].type) {
    case "string":
      return (
        provider.providerAttributes
          .filter(x => x.key === _key)
          .map(x => x.value)
          .join(",") || null
      );
    case "number": {
      const numberValue =
        provider.providerAttributes
          .filter(x => x.key === _key)
          .map(x => x.value)
          .join(",") || "0";
      return parseFloat(numberValue);
    }
    case "boolean": {
      const booleanValue =
        provider.providerAttributes
          .filter(x => x.key === _key)
          .map(x => x.value)
          .join(",") || null;
      return booleanValue ? booleanValue === "true" : false;
    }
    case "option":
      return provider.providerAttributes
        .filter(x => x.key === _key)
        .map(x => possibleValues?.find(v => v.key === x.value)?.description)
        .filter((x): x is string => !!x);
    case "multiple-option":
      if (!possibleValues) return null;
      return possibleValues
        .filter(x => provider.providerAttributes.some(at => at.key === x.key))
        .map(x => x.description)
        .filter((x): x is string => !!x);
    default:
      console.error(`Unknown attribute type: ${providerAttributeSchema[key].type}`);
      return null;
  }
};

function getStringArrayAttribute(key: keyof ProviderAttributesSchema, provider: Provider, schema: ProviderAttributesSchema): string[] | null {
  const value = getProviderAttributeValue(key, provider, schema);
  return Array.isArray(value) ? value : null;
}
