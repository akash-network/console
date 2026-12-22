import { faker } from "@faker-js/faker";

import type {
  GpuDailyStats,
  ProviderDailyStats,
  ResourceUsage
} from "@src/provider/services/provider-inventory-history-http/provider-inventory-history-http.service";

export function createResourceUsage(overrides: Partial<ResourceUsage> = {}): ResourceUsage {
  return {
    active: faker.number.int({ min: 0, max: 1_000_000 }),
    pending: faker.number.int({ min: 0, max: 1_000_000 }),
    available: faker.number.int({ min: 0, max: 1_000_000 }),
    ...overrides
  };
}

export function createProviderDailyStats(overrides: Partial<ProviderDailyStats> = {}): ProviderDailyStats {
  return {
    date: faker.date.past().toISOString().slice(0, 10),
    providerCount: faker.number.int({ min: 1, max: 100 }),
    nodeCount: faker.number.int({ min: 1, max: 500 }),
    gpuNodeCount: faker.number.int({ min: 0, max: 100 }),
    leaseCount: faker.number.int({ min: 0, max: 5000 }),
    deploymentCount: faker.number.int({ min: 0, max: 5000 }),
    cpu: createResourceUsage(),
    gpu: createResourceUsage(),
    memory: createResourceUsage(),
    ephemeralStorage: createResourceUsage(),
    persistentStorage: createResourceUsage(),
    ...overrides
  };
}

export function createGpuDailyStats(overrides: Partial<GpuDailyStats> = {}): GpuDailyStats {
  return {
    date: faker.date.past().toISOString().slice(0, 10),
    vendor: "nvidia",
    model: faker.helpers.arrayElement(["h100", "a100", "rtx4090"]),
    providerCount: faker.number.int({ min: 1, max: 20 }),
    nodeCount: faker.number.int({ min: 1, max: 50 }),
    totalGpus: faker.number.int({ min: 1, max: 400 }),
    leasedGpus: faker.number.int({ min: 0, max: 400 }),
    utilization: faker.number.float({ min: 0, max: 100, fractionDigits: 2 }),
    ...overrides
  };
}
