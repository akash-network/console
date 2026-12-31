import type { LegacyProvider, NetworkCapacity, NormalizedProvider, ProviderUptime } from "@src/parity/checks/provider-normalizers";
import { PROVIDER_RESOURCES, UPTIME_WINDOWS } from "@src/parity/checks/provider-normalizers";
import type { Mismatch } from "@src/parity/report";

/** Both sides geolocate the provider's IP through ip-api, so coordinates further apart than this come from different lookups rather than rounding. */
export const COORDINATE_TOLERANCE_DEGREES = 0.01;

const EXACT_FIELDS = ["akashVersion", "cosmosSdkVersion", "ipCountryCode", "ipRegionCode"] as const;

const COORDINATE_FIELDS = ["ipLat", "ipLon"] as const;

export type ProviderPresence = "online" | "offline" | "not listed";

export interface OnlineOnOneSide {
  owner: string;
  otherSide: ProviderPresence;
}

export interface OnlineSetComparison {
  onBoth: string[];
  legacyOnly: OnlineOnOneSide[];
  inventoryOnly: OnlineOnOneSide[];
  allowedDifference: number;
}

export interface OnlineSetTolerance {
  maxCount: number;
  maxRatio: number;
}

export interface ProviderDetailsComparison {
  mismatches: Mismatch[];
  capacityCompared: boolean;
}

export interface UptimeComparison {
  compared: number;
  mismatches: Mismatch[];
}

/** Matches providers by owner over the online ones each side keeps per host URI; the allowed difference grows with the network so a few providers flapping between two samples do not fail the gate. */
export function compareOnlineSets(legacy: NormalizedProvider[], inventory: NormalizedProvider[], tolerance: OnlineSetTolerance): OnlineSetComparison {
  const legacyByOwner = new Map(legacy.map(provider => [provider.owner, provider]));
  const inventoryByOwner = new Map(inventory.map(provider => [provider.owner, provider]));
  const legacyOnline = new Set(legacy.filter(provider => provider.isOnline).map(provider => provider.owner));
  const inventoryOnline = new Set(inventory.filter(provider => provider.isOnline).map(provider => provider.owner));

  const onBoth = [...legacyOnline].filter(owner => inventoryOnline.has(owner)).sort();
  const legacyOnly = [...legacyOnline]
    .filter(owner => !inventoryOnline.has(owner))
    .sort()
    .map(owner => ({ owner, otherSide: presence(inventoryByOwner.get(owner)) }));
  const inventoryOnly = [...inventoryOnline]
    .filter(owner => !legacyOnline.has(owner))
    .sort()
    .map(owner => ({ owner, otherSide: presence(legacyByOwner.get(owner)) }));
  const union = onBoth.length + legacyOnly.length + inventoryOnly.length;

  return { onBoth, legacyOnly, inventoryOnly, allowedDifference: allowedOnlineDifference(union, tolerance) };
}

export function allowedOnlineDifference(unionSize: number, { maxCount, maxRatio }: OnlineSetTolerance): number {
  return Math.max(maxCount, Math.floor(unionSize * maxRatio));
}

/** Versions and location have to match; capacity is compared on active + pending + available per resource, because what is reserved moves between the two samples while the total only moves when nodes change. */
export function compareProviderDetails(legacy: NormalizedProvider, inventory: NormalizedProvider, capacityTolerance: number): ProviderDetailsComparison {
  const subject = `provider ${legacy.owner}`;
  const mismatches: Mismatch[] = [];

  for (const field of EXACT_FIELDS) {
    if (legacy[field] !== inventory[field]) mismatches.push({ subject: `${subject}.${field}`, expected: legacy[field], actual: inventory[field] });
  }
  for (const field of COORDINATE_FIELDS) {
    if (!isWithinAbsoluteTolerance(legacy[field], inventory[field], COORDINATE_TOLERANCE_DEGREES)) {
      mismatches.push({ subject: `${subject}.${field}`, expected: legacy[field], actual: inventory[field] });
    }
  }
  if (legacy.gpuModels.join(",") !== inventory.gpuModels.join(",")) {
    mismatches.push({ subject: `${subject}.gpuModels`, expected: legacy.gpuModels, actual: inventory.gpuModels });
  }

  if (!legacy.capacity || !inventory.capacity) return { mismatches, capacityCompared: false };
  for (const resource of PROVIDER_RESOURCES) {
    const expected = legacy.capacity[resource];
    const actual = inventory.capacity[resource];
    if (!isWithinRelativeTolerance(expected, actual, capacityTolerance)) mismatches.push({ subject: `${subject}.capacity.${resource}`, expected, actual });
  }
  return { mismatches, capacityCompared: true };
}

export function compareNetworkCapacity(legacy: NetworkCapacity, inventory: NetworkCapacity, tolerance: number): Mismatch[] {
  const mismatches: Mismatch[] = [];
  if (!isWithinRelativeTolerance(legacy.activeProviderCount, inventory.activeProviderCount, tolerance)) {
    mismatches.push({ subject: "network-capacity.activeProviderCount", expected: legacy.activeProviderCount, actual: inventory.activeProviderCount });
  }
  for (const resource of PROVIDER_RESOURCES) {
    const expected = legacy.totals[resource];
    const actual = inventory.totals[resource];
    if (!isWithinRelativeTolerance(expected, actual, tolerance)) mismatches.push({ subject: `network-capacity.${resource}`, expected, actual });
  }
  return mismatches;
}

/** The legacy list serves an uptime of 0 as null, so a window is only compared when both sides have a value. */
export function compareUptimes(legacy: LegacyProvider[], inventory: ReadonlyMap<string, ProviderUptime>, tolerance: number): UptimeComparison {
  const mismatches: Mismatch[] = [];
  let compared = 0;
  for (const provider of legacy) {
    const counterpart = inventory.get(provider.owner);
    if (!counterpart) continue;

    const windows = UPTIME_WINDOWS.filter(window => provider.uptime[window] !== null && counterpart[window] !== null);
    if (windows.length === 0) continue;

    compared++;
    for (const window of windows) {
      if (!isWithinAbsoluteTolerance(provider.uptime[window], counterpart[window], tolerance)) {
        mismatches.push({ subject: `uptime ${provider.owner}.${window}`, expected: provider.uptime[window], actual: counterpart[window] });
      }
    }
  }
  return { compared, mismatches };
}

export function isWithinRelativeTolerance(expected: number, actual: number, tolerance: number): boolean {
  return Math.abs(expected - actual) <= Math.max(Math.abs(expected), Math.abs(actual)) * tolerance;
}

export function isWithinAbsoluteTolerance(expected: number | null, actual: number | null, tolerance: number): boolean {
  if (expected === null || actual === null) return expected === actual;
  return Math.abs(expected - actual) <= tolerance;
}

function presence(provider: NormalizedProvider | undefined): ProviderPresence {
  if (!provider) return "not listed";
  return provider.isOnline ? "online" : "offline";
}
