import type { ProviderVerificationListView } from "@src/provider/provider-verification/provider-verification.schema";
import type { ProviderGpuDriver } from "@src/provider/services/provider-gpu-driver/provider-gpu-driver.service";
import type { CpuArchAgreement } from "@src/utils/cpu-arch/cpu-arch";
import type { CpuProfile, ProviderCpuModel } from "@src/utils/cpu-model/cpu-model";

export interface ProviderList {
  owner: string;
  name: string | null;
  hostUri: string;
  createdHeight: number;
  email: string | null | undefined;
  website: string | null | undefined;
  lastCheckDate: Date | null;
  deploymentCount: number | null | undefined;
  leaseCount: number | null | undefined;
  cosmosSdkVersion: string;
  akashVersion: string;
  ipRegion: string | null;
  ipRegionCode: string | null;
  ipCountry: string | null;
  ipCountryCode: string | null;
  ipLat: string | null;
  ipLon: string | null;
  uptime1d: number | null;
  uptime7d: number | null;
  uptime30d: number | null;
  isValidVersion: boolean;
  isOnline: boolean;
  lastOnlineDate: Date | null;
  isAudited: boolean;
  gpuModels: Array<{
    vendor: string;
    model: string;
    ram: string;
    interface: string;
  }>;
  cpuModels: ProviderCpuModel[];
  cpuProfile: CpuProfile;
  cpuUnreportedNodeCount: number;
  stats: ProviderCapacityStats;
  attributes: Array<{
    key: string;
    value: string;
    auditedBy: string[];
  }>;

  // Attributes schema
  host: string | null;
  organization: string | null;
  statusPage: string | null;
  locationRegion: string | null;
  country: string | null;
  city: string | null;
  timezone: string | null;
  locationType: string | null;
  hostingProvider: string | null;
  hardwareCpu: string | null;
  hardwareCpuArch: string | null;
  hardwareGpuVendor: string | null;
  hardwareGpuModels: string[] | null;
  hardwareDisk: string[] | null;
  featPersistentStorage: boolean;
  featPersistentStorageType: string[] | null;
  hardwareMemory: string | null;
  networkProvider: string | null;
  networkSpeedDown: number;
  networkSpeedUp: number;
  tier: string | null;
  featEndpointCustomDomain: boolean;
  workloadSupportChia: boolean;
  workloadSupportChiaCapabilities: string[] | null;
  featEndpointIp: boolean;
  verification: ProviderVerificationListView | null;
}

export interface ProviderCapacityStats {
  cpu: StatsItem;
  gpu: StatsItem;
  memory: StatsItem;
  storage: {
    ephemeral: StatsItem;
    persistent: StatsItem;
    total: StatsItem;
  };
}

export interface ProviderDetail extends ProviderList {
  reportedCpuArchs: string[];
  cpuArchAgreement: CpuArchAgreement;
  gpuDrivers: ProviderGpuDriver[];
  reclamationWindow?: number | null;
  uptime: {
    id: string;
    isOnline: boolean;
    checkDate: Date;
  }[];
}

export interface StatsItem {
  active: number;
  available: number;
  pending: number;
  total: number;
}
