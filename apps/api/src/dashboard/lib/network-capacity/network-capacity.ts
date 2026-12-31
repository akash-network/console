import type {
  InventoryNetworkCapacity,
  ResourceTotals
} from "@src/provider/services/provider-inventory-capacity-http/provider-inventory-capacity-http.service";
import type { ProviderCapacityStats, StatsItem } from "@src/types/provider";

export interface NetworkCapacity {
  resources: ProviderCapacityStats;
  activeProviderCount: number;
}

export function fromInventoryNetworkCapacity({ resources, activeProviderCount }: InventoryNetworkCapacity): NetworkCapacity {
  return {
    resources: {
      cpu: toStatsItem(resources.cpu),
      gpu: toStatsItem(resources.gpu),
      memory: toStatsItem(resources.memory),
      storage: {
        ephemeral: toStatsItem(resources.storage.ephemeral),
        persistent: toStatsItem(resources.storage.persistent),
        total: toStatsItem(resources.storage.total)
      }
    },
    activeProviderCount
  };
}

function toStatsItem({ active, pending, available, total }: ResourceTotals): StatsItem {
  return { active, pending, available, total };
}
