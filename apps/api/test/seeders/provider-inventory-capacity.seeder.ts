import { faker } from "@faker-js/faker";

import type {
  InventoryGpuDevice,
  InventoryGpuNode,
  InventoryNetworkCapacity,
  ResourceTotals
} from "@src/provider/services/provider-inventory-capacity-http/provider-inventory-capacity-http.service";
import { createAkashAddress } from "./akash-address.seeder";

export function createResourceTotals(overrides: Partial<ResourceTotals> = {}): ResourceTotals {
  const active = overrides.active ?? faker.number.int({ min: 0, max: 1_000_000 });
  const pending = overrides.pending ?? faker.number.int({ min: 0, max: 1_000_000 });
  const available = overrides.available ?? faker.number.int({ min: 0, max: 1_000_000 });

  return { active, pending, available, total: overrides.total ?? active + pending + available };
}

export function createInventoryNetworkCapacity(overrides: Partial<InventoryNetworkCapacity> = {}): InventoryNetworkCapacity {
  return {
    activeProviderCount: faker.number.int({ min: 1, max: 100 }),
    nodeCount: faker.number.int({ min: 1, max: 500 }),
    resources: {
      cpu: createResourceTotals(),
      gpu: createResourceTotals(),
      memory: createResourceTotals(),
      storage: { ephemeral: createResourceTotals(), persistent: createResourceTotals(), total: createResourceTotals() }
    },
    ...overrides
  };
}

export function createInventoryGpuDevice(overrides: Partial<InventoryGpuDevice> = {}): InventoryGpuDevice {
  return {
    vendor: "nvidia",
    name: faker.helpers.arrayElement(["h100", "a100", "rtx4090"]),
    modelId: faker.string.hexadecimal({ length: 4, prefix: "" }),
    interface: faker.helpers.arrayElement(["pcie", "sxm5"]),
    memorySize: faker.helpers.arrayElement(["24Gi", "40Gi", "80Gi"]),
    ...overrides
  };
}

export function createInventoryGpuNode(overrides: Partial<InventoryGpuNode> = {}): InventoryGpuNode {
  const gpuAllocatable = overrides.gpuAllocatable ?? faker.number.int({ min: 1, max: 8 });

  return {
    owner: createAkashAddress(),
    hostUri: faker.internet.url({ appendSlash: false }),
    name: faker.string.alphanumeric(8),
    gpuAllocatable,
    gpuAllocated: faker.number.int({ min: 0, max: gpuAllocatable }),
    gpus: [createInventoryGpuDevice()],
    ...overrides
  };
}
