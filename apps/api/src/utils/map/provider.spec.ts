import type { Provider } from "@akashnetwork/database/dbSchemas/akash";
import type { ProviderAttributesSchema } from "@akashnetwork/http-sdk";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { mapProviderToList } from "./provider";
import type { ProviderStatus } from "./provider-status";

import { createProviderSeed } from "@test/seeders/provider.seeder";
import { createProviderStatus } from "@test/seeders/provider-state.seeder";

describe(mapProviderToList.name, () => {
  it("takes the off-chain fields from the provider's status", () => {
    const lastCheckDate = new Date("2026-12-20T10:00:00.000Z");
    const lastOnlineDate = new Date("2026-12-20T09:00:00.000Z");
    const { result } = setup({
      status: createProviderStatus({
        isOnline: true,
        lastCheckDate,
        lastOnlineDate,
        cosmosSdkVersion: "0.45.16",
        akashVersion: "0.6.4",
        ipRegion: "Ontario",
        ipRegionCode: "ON",
        ipCountry: "Canada",
        ipCountryCode: "CA",
        ipLat: "43.6532",
        ipLon: "-79.3832",
        uptime1d: 1,
        uptime7d: 0.99,
        uptime30d: 0.95,
        leaseCount: 12,
        deploymentCount: 9
      })
    });

    expect(result).toMatchObject({
      lastCheckDate,
      lastOnlineDate,
      cosmosSdkVersion: "0.45.16",
      akashVersion: "0.6.4",
      ipRegion: "Ontario",
      ipRegionCode: "ON",
      ipCountry: "Canada",
      ipCountryCode: "CA",
      ipLat: "43.6532",
      ipLon: "-79.3832",
      uptime1d: 1,
      uptime7d: 0.99,
      uptime30d: 0.95,
      leaseCount: 12,
      deploymentCount: 9,
      isOnline: true,
      isValidVersion: true
    });
  });

  it("names an online provider after its host and leaves an offline one unnamed", () => {
    const hostUri = "https://provider.example.com:8443";

    expect(setup({ hostUri, status: createProviderStatus({ isOnline: true }) }).result.name).toBe("provider.example.com");
    expect(setup({ hostUri, status: createProviderStatus({ isOnline: false }) }).result.name).toBeNull();
  });

  it("reports a zero uptime and empty location as unknown, as the legacy indexer did", () => {
    const { result } = setup({
      status: createProviderStatus({
        uptime1d: 0,
        uptime7d: 0,
        uptime30d: 0,
        ipRegion: "",
        ipRegionCode: "",
        ipCountry: "",
        ipCountryCode: "",
        ipLat: "",
        ipLon: ""
      })
    });

    expect(result).toMatchObject({
      uptime1d: null,
      uptime7d: null,
      uptime30d: null,
      ipRegion: null,
      ipRegionCode: null,
      ipCountry: null,
      ipCountryCode: null,
      ipLat: null,
      ipLon: null
    });
  });

  it("totals each resource from what is active, pending and available", () => {
    const { result } = setup({
      status: createProviderStatus({
        resources: {
          cpu: { active: 1, pending: 2, available: 3 },
          gpu: { active: 4, pending: 5, available: 6 },
          memory: { active: 7, pending: 8, available: 9 },
          ephemeralStorage: { active: 10, pending: 11, available: 12 },
          persistentStorage: { active: 13, pending: 14, available: 15 }
        }
      })
    });

    expect(result.stats).toEqual({
      cpu: { active: 1, pending: 2, available: 3, total: 6 },
      gpu: { active: 4, pending: 5, available: 6, total: 15 },
      memory: { active: 7, pending: 8, available: 9, total: 24 },
      storage: {
        ephemeral: { active: 10, pending: 11, available: 12, total: 33 },
        persistent: { active: 13, pending: 14, available: 15, total: 42 },
        total: { active: 23, pending: 25, available: 27, total: 75 }
      }
    });
  });

  it("keeps only the active quantities of a provider on a cosmos sdk older than 0.45.9", () => {
    const resources = {
      cpu: { active: 1, pending: 2, available: 3 },
      gpu: { active: 4, pending: 5, available: 6 },
      memory: { active: 7, pending: 8, available: 9 },
      ephemeralStorage: { active: 10, pending: 11, available: 12 },
      persistentStorage: { active: 13, pending: 14, available: 15 }
    };
    const { result } = setup({ status: createProviderStatus({ cosmosSdkVersion: "0.45.8", resources }) });

    expect(result.isValidVersion).toBe(false);
    expect(result.stats.cpu).toEqual({ active: 1, pending: 0, available: 0, total: 0 });
    expect(result.stats.storage.total).toEqual({ active: 23, pending: 0, available: 0, total: 0 });
  });

  it("treats a provider whose cosmos sdk version is unknown as outdated", () => {
    const { result } = setup({ status: createProviderStatus({ cosmosSdkVersion: null }) });

    expect(result.isValidVersion).toBe(false);
    expect(result.stats.gpu.available).toBe(0);
  });

  it("counts nothing for a provider with no known capacity", () => {
    const { result } = setup({ status: createProviderStatus({ resources: null }) });

    const nothing = { active: 0, pending: 0, available: 0, total: 0 };
    expect(result.stats).toEqual({ cpu: nothing, gpu: nothing, memory: nothing, storage: { ephemeral: nothing, persistent: nothing, total: nothing } });
  });

  it("lists each GPU model its nodes run once and describes their CPUs", () => {
    const h100 = { vendor: "nvidia", name: "h100", interface: "sxm5", memorySize: "80Gi" };
    const { result } = setup({
      status: createProviderStatus({
        nodes: [
          { gpus: [h100, h100], cpus: [{ vendor: "AuthenticAMD", model: "AMD EPYC 7763 64-Core Processor", vcores: 128, arch: "amd64" }] },
          { gpus: [{ ...h100, name: "a100" }], cpus: [] }
        ]
      })
    });

    expect(result.gpuModels).toEqual([
      { vendor: "nvidia", model: "h100", ram: "80Gi", interface: "sxm5" },
      { vendor: "nvidia", model: "a100", ram: "80Gi", interface: "sxm5" }
    ]);
    expect(result.cpuModels).toEqual([
      { vendor: "AMD", model: "EPYC 7763", generation: "Milan", baseFrequencyMhz: null, isVirtual: false, threads: 128, nodeCount: 1 }
    ]);
    expect(result.cpuProfile).toBe("mixed");
    expect(result.cpuUnreportedNodeCount).toBe(1);
  });

  function setup(input: { status: ProviderStatus; hostUri?: string }) {
    const provider = mock<Provider>({
      ...createProviderSeed({ hostUri: input.hostUri }),
      providerAttributes: [],
      providerAttributeSignatures: []
    });
    const attributeSchema = mock<ProviderAttributesSchema>(
      Object.fromEntries(
        ["email", "website", "host", "organization", "status-page", "location-region", "country", "city", "timezone", "location-type"]
          .concat(["hosting-provider", "hardware-cpu", "hardware-cpu-arch", "hardware-gpu", "hardware-gpu-model", "hardware-disk"])
          .concat(["feat-persistent-storage", "feat-persistent-storage-type", "hardware-memory", "network-provider", "network-speed-down"])
          .concat([
            "network-speed-up",
            "tier",
            "feat-endpoint-custom-domain",
            "workload-support-chia",
            "workload-support-chia-capabilities",
            "feat-endpoint-ip"
          ])
          .map(key => [key, { key, type: "string", required: false, description: key, values: null }])
      )
    );

    return { result: mapProviderToList(provider, attributeSchema, [], input.status) };
  }
});
