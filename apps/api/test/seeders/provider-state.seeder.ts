import { faker } from "@faker-js/faker";

import type {
  ProviderState,
  ProviderUptime,
  ProviderUptimeDetail
} from "@src/provider/services/provider-inventory-state-http/provider-inventory-state-http.service";
import type { ProviderStatus } from "@src/utils/map/provider-status";
import { createAkashAddress } from "./akash-address.seeder";
import { createResourceUsage } from "./provider-daily-stats.seeder";

export function createProviderState(overrides: Partial<ProviderState> = {}): ProviderState {
  return {
    owner: createAkashAddress(),
    hostUri: `https://${faker.internet.domainName()}:8443`,
    isOnline: true,
    lastSeenAt: faker.date.recent().toISOString(),
    akashVersion: faker.system.semver(),
    cosmosSdkVersion: "0.45.16",
    ipRegion: faker.location.state(),
    ipRegionCode: faker.location.state({ abbreviated: true }),
    ipCountry: faker.location.country(),
    ipCountryCode: faker.location.countryCode(),
    ipLat: faker.location.latitude(),
    ipLon: faker.location.longitude(),
    leaseCount: faker.number.int({ min: 0, max: 500 }),
    deploymentCount: faker.number.int({ min: 0, max: 500 }),
    stats: {
      cpu: createResourceUsage(),
      gpu: createResourceUsage(),
      memory: createResourceUsage(),
      ephemeralStorage: createResourceUsage(),
      persistentStorage: createResourceUsage()
    },
    nodes: [],
    ...overrides
  };
}

export function createProviderUptime(overrides: Partial<ProviderUptime> = {}): ProviderUptime {
  return {
    owner: createAkashAddress(),
    uptime1d: faker.number.float({ min: 0.01, max: 1, multipleOf: 0.01 }),
    uptime7d: faker.number.float({ min: 0.01, max: 1, multipleOf: 0.01 }),
    uptime30d: faker.number.float({ min: 0.01, max: 1, multipleOf: 0.01 }),
    ...overrides
  };
}

export function createProviderUptimeDetail(overrides: Partial<ProviderUptimeDetail> = {}): ProviderUptimeDetail {
  return {
    ...createProviderUptime(overrides),
    timeline: [],
    ...overrides
  };
}

export function createProviderStatus(overrides: Partial<ProviderStatus> = {}): ProviderStatus {
  return {
    isOnline: true,
    lastCheckDate: faker.date.recent(),
    lastOnlineDate: faker.date.recent(),
    cosmosSdkVersion: "0.45.16",
    akashVersion: faker.system.semver(),
    ipRegion: faker.location.state(),
    ipRegionCode: faker.location.state({ abbreviated: true }),
    ipCountry: faker.location.country(),
    ipCountryCode: faker.location.countryCode(),
    ipLat: String(faker.location.latitude()),
    ipLon: String(faker.location.longitude()),
    uptime1d: faker.number.float({ min: 0.01, max: 1, multipleOf: 0.01 }),
    uptime7d: faker.number.float({ min: 0.01, max: 1, multipleOf: 0.01 }),
    uptime30d: faker.number.float({ min: 0.01, max: 1, multipleOf: 0.01 }),
    leaseCount: faker.number.int({ min: 0, max: 500 }),
    deploymentCount: faker.number.int({ min: 0, max: 500 }),
    resources: {
      cpu: createResourceUsage(),
      gpu: createResourceUsage(),
      memory: createResourceUsage(),
      ephemeralStorage: createResourceUsage(),
      persistentStorage: createResourceUsage()
    },
    nodes: [],
    ...overrides
  };
}
