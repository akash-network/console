import type { ProviderSnapshot } from "@akashnetwork/database/dbSchemas/akash";
import { Provider, ProviderAttribute, ProviderAttributeSignature } from "@akashnetwork/database/dbSchemas/akash";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import subDays from "date-fns/subDays";
import map from "lodash/map";
import nock from "nock";
import type { CreationAttributes } from "sequelize";
import { container } from "tsyringe";

import { cacheEngine } from "@src/caching/helpers";
import { AUDITOR, TRIAL_ATTRIBUTE } from "@src/deployment/config/provider.config";
import type { ProviderListResponse, ProviderLocationsResponse, ProviderResponse, ProviderSearchResponse } from "@src/provider/http-schemas/provider.schema";
import { PROVIDER_CONFIG } from "@src/provider/providers/config.provider";
import { app, initDb } from "@src/rest-app";

import {
  createAkashAddress,
  createDay,
  createDeployment,
  createDeploymentGroup,
  createLease,
  createProvider,
  createProviderSeed,
  createProviderSnapshot,
  createProviderSnapshotNode,
  createProviderSnapshotNodeCpu,
  createProviderSnapshotNodeGpu
} from "@test/seeders";
import { seedDeploymentSetting } from "@test/seeders/db/deployment-setting.seeder";
import { seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { createLeaseGpuReading } from "@test/seeders/lease-gpu-reading.seeder";

describe("Providers", () => {
  let providers: Provider[];
  let providerSnapshots: ProviderSnapshot[];

  beforeAll(async () => {
    await initDb();

    providers = await Promise.all([createProvider(), createProvider(), createProvider()]);
    providerSnapshots = await Promise.all([
      createProviderSnapshot({
        owner: providers[0].owner,
        checkDate: subDays(new Date("2025-01-01T00:00:00.000Z"), 1),
        availableCPU: 1,
        availableGPU: 2,
        availableMemory: 3,
        availablePersistentStorage: 4,
        availableEphemeralStorage: 5
      }),
      createProviderSnapshot({
        owner: providers[0].owner,
        checkDate: subDays(new Date("2025-01-01T00:00:00.000Z"), 2),
        availableCPU: 11,
        availableGPU: 12,
        availableMemory: 13,
        availablePersistentStorage: 14,
        availableEphemeralStorage: 15
      }),
      createProviderSnapshot({
        owner: providers[1].owner,
        checkDate: subDays(new Date("2025-01-01T00:00:00.000Z"), 1),
        availableCPU: 21,
        availableGPU: 22,
        availableMemory: 23,
        availablePersistentStorage: 24,
        availableEphemeralStorage: 25
      }),
      createProviderSnapshot({
        owner: providers[1].owner,
        checkDate: subDays(new Date("2025-01-01T00:00:00.000Z"), 2),
        availableCPU: 31,
        availableGPU: 32,
        availableMemory: 33,
        availablePersistentStorage: 34,
        availableEphemeralStorage: 35
      })
    ]);
    providers[0].update({
      lastSuccessfulSnapshotId: providerSnapshots[0].id
    });
    providers[1].update({
      lastSuccessfulSnapshotId: providerSnapshots[2].id
    });

    const createProviderAttributeSignature = async (provider: string, key: string) => {
      return await ProviderAttributeSignature.create({
        provider,
        auditor: AUDITOR,
        key,
        value: "true"
      });
    };

    await createProviderAttributeSignature(providers[0].owner, TRIAL_ATTRIBUTE);
  });

  afterAll(async () => {
    await container.dispose();
    cacheEngine.clearAllKeyInCache();
  });

  afterEach(() => {
    nock.cleanAll();
  });

  const expectProviders = (providersFound: { owner: string }[], providersExpected: { owner: string }[]) => {
    expect(providersFound.length).toBe(providersExpected.length);

    const ownersFound = map(providersFound, "owner");
    providersExpected.forEach(provider => {
      expect(ownersFound).toContain(provider.owner);
    });
  };

  describe("GET /v1/providers", () => {
    it("returns all providers by default", async () => {
      const response = await app.request("/v1/providers");

      const data = (await response.json()) as ProviderListResponse;

      expect(response.status).toBe(200);
      expectProviders(data, providers);
    });

    it("returns all providers when scope=all", async () => {
      const response = await app.request("/v1/providers?scope=all");

      const data = (await response.json()) as ProviderListResponse;

      expect(response.status).toBe(200);
      expectProviders(data, providers);
    });

    it("returns trial providers when scope=trial", async () => {
      const response = await app.request("/v1/providers?scope=trial");

      const data = (await response.json()) as ProviderListResponse;

      expect(response.status).toBe(200);
      expectProviders(data, [providers[0]]);
    });

    it("returns only providers matching the addresses filter", async () => {
      const response = await app.request(`/v1/providers?addresses=${providers[0].owner},${providers[2].owner}`);

      const data = (await response.json()) as ProviderListResponse;

      expect(response.status).toBe(200);
      expectProviders(data, [providers[0], providers[2]]);
    });

    it("returns only matching trial providers when addresses and scope=trial are combined", async () => {
      const response = await app.request(`/v1/providers?scope=trial&addresses=${providers[0].owner},${providers[1].owner}`);

      const data = (await response.json()) as ProviderListResponse;

      expect(response.status).toBe(200);
      expectProviders(data, [providers[0]]);
    });

    it("returns an empty array for unknown addresses", async () => {
      const response = await app.request("/v1/providers?addresses=akash1unknown");

      const data = (await response.json()) as ProviderListResponse;

      expect(response.status).toBe(200);
      expect(data).toEqual([]);
    });

    it("returns 400 when more than 20 addresses are provided", async () => {
      const addresses = Array.from({ length: 21 }, (_, i) => `akash1addr${i}`).join(",");
      const response = await app.request(`/v1/providers?addresses=${addresses}`);

      expect(response.status).toBe(400);
    });
  });

  describe("GET /v1/provider-search", () => {
    it("answers a page of the providers matching the filters and how many matched", async () => {
      const matching = await Promise.all([createProvider({ isOnline: true }), createProvider({ isOnline: true }), createProvider({ isOnline: true })]);
      const offline = await createProvider({ isOnline: false });
      const unaudited = await Provider.create(createProviderSeed({ isOnline: true }));
      const addresses = [...matching, offline, unaudited].map(provider => provider.owner).join(",");

      const response = await app.request(`/v1/provider-search?addresses=${addresses}&online=true&audited=true&skip=1&limit=1`);

      const { data } = (await response.json()) as ProviderSearchResponse;
      expect(response.status).toBe(200);
      expect(data.pagination).toEqual({ total: 3, skip: 1, limit: 1, hasMore: true });
      expect(data.providers).toHaveLength(1);
      expect(map(matching, "owner")).toContain(data.providers[0].owner);
    });

    it("finds a provider by part of its host URI", async () => {
      const provider = await createProvider({ hostUri: "https://provider.searchable-host.example.com:8443" });

      const response = await app.request("/v1/provider-search?search=SEARCHABLE-HOST");

      const { data } = (await response.json()) as ProviderSearchResponse;
      expect(map(data.providers, "owner")).toEqual([provider.owner]);
    });

    it("orders providers by how many leases the wallet holds on them", async () => {
      const walletAddress = createAkashAddress();
      const [mostlyClosed, runningOne, runningTwo] = await Promise.all([createProvider(), createProvider(), createProvider()]);
      const deployment = await createDeployment({ owner: walletAddress });
      const deploymentGroup = await createDeploymentGroup({ deploymentId: deployment.id, owner: walletAddress });
      const leaseOf = (provider: Provider, closedHeight: number | null) =>
        createLease({
          owner: walletAddress,
          providerAddress: provider.owner,
          deploymentId: deployment.id,
          deploymentGroupId: deploymentGroup.id,
          closedHeight
        });
      await Promise.all([
        leaseOf(mostlyClosed, 10),
        leaseOf(mostlyClosed, 20),
        leaseOf(mostlyClosed, 30),
        leaseOf(runningOne, null),
        leaseOf(runningTwo, null),
        leaseOf(runningTwo, null)
      ]);
      const addresses = [mostlyClosed, runningOne, runningTwo].map(provider => provider.owner).join(",");

      const [allLeases, activeLeases] = await Promise.all([
        app.request(`/v1/provider-search?addresses=${addresses}&sort=wallet-leases-desc&walletAddress=${walletAddress}`),
        app.request(`/v1/provider-search?addresses=${addresses}&sort=wallet-active-leases-desc&walletAddress=${walletAddress}`)
      ]);

      expect(map(((await allLeases.json()) as ProviderSearchResponse).data.providers, "owner")).toEqual([
        mostlyClosed.owner,
        runningTwo.owner,
        runningOne.owner
      ]);
      expect(map(((await activeLeases.json()) as ProviderSearchResponse).data.providers, "owner")).toEqual([
        runningTwo.owner,
        runningOne.owner,
        mostlyClosed.owner
      ]);
    });

    it("keeps providers in one of the requested regions that run one of the requested GPU models", async () => {
      const [europeH100, europeCpuOnly, usH100] = await Promise.all([
        createProviderInRegion("eu-central", ["h100"]),
        createProviderInRegion("eu-central", []),
        createProviderInRegion("na-us-west", ["h100"])
      ]);
      const addresses = [europeH100, europeCpuOnly, usH100].map(provider => provider.owner).join(",");

      const response = await app.request(`/v1/provider-search?addresses=${addresses}&regions=eu-central,as-southeast&gpuModels=H100`);

      const { data } = (await response.json()) as ProviderSearchResponse;
      expect(response.status).toBe(200);
      expect(map(data.providers, "owner")).toEqual([europeH100.owner]);
    });

    it("returns each provider's CPU models with the search results", async () => {
      const xeon = await createProviderWithNodes([[{ vendor: "GenuineIntel", model: "Intel(R) Xeon(R) Gold 6248R CPU @ 3.00GHz", vcores: 96 }], []]);

      const response = await app.request(`/v1/provider-search?addresses=${xeon.owner}`);

      const { data } = (await response.json()) as ProviderSearchResponse;
      expect(map(data.providers, "owner")).toEqual([xeon.owner]);
      expect(data.providers[0].cpuProfile).toBe("mixed");
      expect(data.providers[0].cpuUnreportedNodeCount).toBe(1);
      expect(data.providers[0].cpuModels).toEqual([
        { vendor: "Intel", model: "Xeon Gold 6248R", generation: "Cascade Lake", baseFrequencyMhz: 3000, isVirtual: false, threads: 96, nodeCount: 1 }
      ]);
    });

    it("keeps the providers that run a CPU of the given vendor, model and generation, including the ones that also run others", async () => {
      const [milan, genoa, xeon, mixed] = await Promise.all([
        createProviderWithNodes([[{ vendor: "AuthenticAMD", model: "AMD EPYC 7763 64-Core Processor", vcores: 128 }]]),
        createProviderWithNodes([[{ vendor: "AuthenticAMD", model: "AMD EPYC 9654 96-Core Processor", vcores: 192 }]]),
        createProviderWithNodes([[{ vendor: "GenuineIntel", model: "Intel(R) Xeon(R) Gold 6248R CPU @ 3.00GHz", vcores: 96 }]]),
        createProviderWithNodes([
          [{ vendor: "AuthenticAMD", model: "AMD EPYC 7763 64-Core Processor", vcores: 128 }],
          [{ vendor: "GenuineIntel", model: "Intel(R) Xeon(R) Gold 6248R CPU @ 3.00GHz", vcores: 96 }]
        ])
      ]);
      const addresses = [milan, genoa, xeon, mixed].map(provider => provider.owner).join(",");

      const ownersFor = async (filter: string) => {
        const response = await app.request(`/v1/provider-search?addresses=${addresses}&${filter}`);
        const { data } = (await response.json()) as ProviderSearchResponse;
        return map(data.providers, "owner").sort();
      };

      expect(await ownersFor("cpuVendors=amd")).toEqual([milan.owner, genoa.owner, mixed.owner].sort());
      expect(await ownersFor(`cpuModels=${encodeURIComponent("Xeon Gold 6248R")}`)).toEqual([xeon.owner, mixed.owner].sort());
      expect(await ownersFor("cpuVendors=AMD&cpuGenerations=genoa")).toEqual([genoa.owner]);
      expect(await ownersFor("cpuVendors=intel&cpuGenerations=milan")).toEqual([]);
    });

    it("refuses more than 50 regions", async () => {
      const regions = Array.from({ length: 51 }, (_, index) => `region-${index}`).join(",");

      const response = await app.request(`/v1/provider-search?regions=${regions}`);

      expect(response.status).toBe(400);
    });

    it("refuses to sort by a wallet's leases without the wallet address", async () => {
      const response = await app.request("/v1/provider-search?sort=wallet-leases-desc");

      expect(response.status).toBe(400);
    });

    it("refuses a page longer than 100 providers", async () => {
      const response = await app.request("/v1/provider-search?limit=101");

      expect(response.status).toBe(400);
    });
  });

  describe("GET /v1/provider-locations", () => {
    it("locates online providers and leaves offline ones out", async () => {
      const online = await createProviderInRegion("na-ca-central", ["h100", "h100", "a100"], {
        isOnline: true,
        cosmosSdkVersion: "v0.47.0",
        ipRegion: "Quebec",
        ipCountryCode: "CA",
        ipLat: "45.5",
        ipLon: "-73.6",
        uptime30d: 0.995
      });
      const offline = await createProvider({ isOnline: false });

      const response = await app.request("/v1/provider-locations");

      const { data } = (await response.json()) as ProviderLocationsResponse;
      const location = data.find(({ owner }) => owner === online.owner);
      expect(response.status).toBe(200);
      expect(location).toEqual({
        owner: online.owner,
        name: new URL(online.hostUri).hostname,
        hostUri: online.hostUri,
        ipRegion: "Quebec",
        ipCountryCode: "CA",
        ipLat: "45.5",
        ipLon: "-73.6",
        isAudited: true,
        locationRegion: "na-ca-central",
        uptime30d: 0.995,
        gpuModels: expect.arrayContaining(["h100", "a100"]),
        cpus: [],
        stats: expect.objectContaining({ gpu: expect.objectContaining({ available: 4, active: 2, pending: 0 }) })
      });
      expect(location?.gpuModels).toHaveLength(2);
      expect(map(data, "owner")).not.toContain(offline.owner);
    });
  });

  describe("GET /v1/providers/:address", () => {
    it("returns a provider by address", async () => {
      const response = await app.request(`/v1/providers/${providers[0].owner}`);

      const data = (await response.json()) as ProviderResponse;

      expect(response.status).toBe(200);
      expect(data.owner).toEqual(providers[0].owner);
    });

    it("returns a 404 when provider is not found", async () => {
      const response = await app.request(`/v1/providers/not-found`);

      expect(response.status).toBe(404);
    });

    it("reports the architectures its nodes run and flags a declaration they contradict", async () => {
      const provider = await createProviderWithNodeCpus(["arm64", null], "x86-64");

      const response = await app.request(`/v1/providers/${provider.owner}`);

      const data = (await response.json()) as ProviderResponse;
      expect(response.status).toBe(200);
      expect(data.hardwareCpuArch).toBe("x86-64");
      expect(data.reportedCpuArchs).toEqual(["arm64"]);
      expect(data.cpuArchAgreement).toBe("mismatch");
    });

    it("agrees when the declared architecture is spelled differently from the one the nodes report", async () => {
      const provider = await createProviderWithNodeCpus(["x86_64"], "x86-64");

      const response = await app.request(`/v1/providers/${provider.owner}`);

      const data = (await response.json()) as ProviderResponse;
      expect(data.reportedCpuArchs).toEqual(["amd64"]);
      expect(data.cpuArchAgreement).toBe("match");
    });

    it("leaves the architecture unknown instead of assuming amd64 when nodes report none", async () => {
      const provider = await createProviderWithNodeCpus([null], undefined);

      const response = await app.request(`/v1/providers/${provider.owner}`);

      const data = (await response.json()) as ProviderResponse;
      expect(data.hardwareCpuArch).toBeNull();
      expect(data.reportedCpuArchs).toEqual([]);
      expect(data.cpuArchAgreement).toBe("unknown");
    });

    it("lists each CPU model its nodes run and calls the provider mixed when there are several", async () => {
      const provider = await createProviderWithNodes([
        [{ vendor: "AuthenticAMD", model: "AMD EPYC 7763 64-Core Processor", vcores: 128 }],
        [{ vendor: "AuthenticAMD", model: "AMD EPYC 7763 64-Core Processor", vcores: 128 }],
        [{ vendor: "GenuineIntel", model: "Intel(R) Xeon(R) Gold 6248R CPU @ 3.00GHz", vcores: 96 }]
      ]);

      const response = await app.request(`/v1/providers/${provider.owner}`);

      const data = (await response.json()) as ProviderResponse;
      expect(response.status).toBe(200);
      expect(data.cpuProfile).toBe("mixed");
      expect(data.cpuModels).toEqual([
        { vendor: "AMD", model: "EPYC 7763", generation: "Milan", baseFrequencyMhz: null, isVirtual: false, threads: 256, nodeCount: 2 },
        { vendor: "Intel", model: "Xeon Gold 6248R", generation: "Cascade Lake", baseFrequencyMhz: 3000, isVirtual: false, threads: 96, nodeCount: 1 }
      ]);
    });

    it("leaves the CPU profile unknown when the provider has no successful snapshot", async () => {
      const provider = await createProvider();

      const response = await app.request(`/v1/providers/${provider.owner}`);

      const data = (await response.json()) as ProviderResponse;
      expect(data.cpuProfile).toBe("unknown");
      expect(data.cpuModels).toEqual([]);
      expect(data.cpuUnreportedNodeCount).toBe(0);
    });

    it("lists the nvidia drivers enough independent workloads reported, most widely reported first, with the cuda version each supports", async () => {
      const provider = await createProvider();
      const newestReadAt = subDays(new Date(), 1);
      const lastReadAt = subDays(new Date(), 2);
      const firstReadAt = subDays(new Date(), 5);
      nock("https://developer.download.nvidia.com")
        .get("/compute/cuda/repos/ubuntu2404/x86_64/")
        .reply(200, "<a href='cuda-compat-13-5_620.10.01-1ubuntu1_amd64.deb'>cuda-compat-13-5_620.10.01-1ubuntu1_amd64.deb</a>");
      await Promise.all([
        seedDriverReports({ provider: provider.owner, driverVersion: "550.54.15", readAt: lastReadAt, reporterCount: 4 }),
        seedDriverReports({ provider: provider.owner, driverVersion: "620.10.01", readAt: newestReadAt, reporterCount: 3 }),
        seedDriverReports({ provider: provider.owner, driverVersion: "535.183.01", readAt: firstReadAt, reporterCount: 2 })
      ]);

      const response = await app.request(`/v1/providers/${provider.owner}`);

      const data = (await response.json()) as ProviderResponse;
      expect(response.status).toBe(200);
      expect(data.gpuDrivers).toEqual([
        { driverVersion: "550.54.15", cudaVersion: "12.4", lastSeenDate: lastReadAt.toISOString().slice(0, 10) },
        { driverVersion: "620.10.01", cudaVersion: "13.5", lastSeenDate: newestReadAt.toISOString().slice(0, 10) }
      ]);
    });

    it("answers the reclamation window the provider inventory reports", async () => {
      const provider = await createProvider();
      nock(inventoryUrl())
        .get(`/v1/providers/${provider.owner}`)
        .reply(200, { owner: provider.owner, hostUri: provider.hostUri, isOnline: true, reclamationWindow: 86400 });

      const response = await app.request(`/v1/providers/${provider.owner}`);

      const data = (await response.json()) as ProviderResponse;
      expect(response.status).toBe(200);
      expect(data.reclamationWindow).toBe(86400);
    });

    it("answers a null reclamation window for a provider the inventory does not know", async () => {
      const provider = await createProvider();
      nock(inventoryUrl()).get(`/v1/providers/${provider.owner}`).reply(404, { message: "not found" });

      const response = await app.request(`/v1/providers/${provider.owner}`);

      const data = (await response.json()) as ProviderResponse;
      expect(response.status).toBe(200);
      expect(data.reclamationWindow).toBeNull();
    });

    it("still answers the provider without a reclamation window when the inventory fails", async () => {
      const provider = await createProvider();
      nock(inventoryUrl()).get(`/v1/providers/${provider.owner}`).reply(503);

      const response = await app.request(`/v1/providers/${provider.owner}`);

      const data = (await response.json()) as ProviderResponse;
      expect(response.status).toBe(200);
      expect(data.owner).toBe(provider.owner);
      expect(data).not.toHaveProperty("reclamationWindow");
    });

    it("lists no gpu drivers for a provider none of whose leases has been read", async () => {
      const provider = await createProvider();

      const response = await app.request(`/v1/providers/${provider.owner}`);

      const data = (await response.json()) as ProviderResponse;
      expect(data.gpuDrivers).toEqual([]);
    });

    async function seedDriverReports(input: { provider: string; driverVersion: string; readAt: Date; reporterCount: number }) {
      await Promise.all(
        Array.from({ length: input.reporterCount }, async () => {
          const { user } = await seedUserWithWallet();
          await seedDeploymentSetting({
            userId: user.id,
            detectedGpus: [createLeaseGpuReading({ provider: input.provider, driverVersion: input.driverVersion, detectedAt: input.readAt.toISOString() })]
          });
        })
      );
    }

    function inventoryUrl() {
      return container.resolve(PROVIDER_CONFIG).PROVIDER_INVENTORY_API_URL;
    }

    async function createProviderWithNodeCpus(archs: (string | null)[], declaredArch: string | undefined) {
      const provider = await createProvider();
      const snapshot = await createProviderSnapshot({ owner: provider.owner, isOnline: true });
      await provider.update({ lastSuccessfulSnapshotId: snapshot.id });
      const node = await createProviderSnapshotNode({ snapshotId: snapshot.id });
      await Promise.all(archs.map(arch => createProviderSnapshotNodeCpu({ snapshotNodeId: node.id, arch })));

      if (declaredArch) {
        await ProviderAttribute.create({ provider: provider.owner, key: "capabilities/cpu/arch", value: declaredArch });
      }

      return provider;
    }
  });

  describe("GET /v1/providers/{providerAddress}/active-leases-graph-data", () => {
    it("returns the active leases graph data for a provider", async () => {
      const providerAddress = "akash18ga02jzaq8cw52anyhzkwta5wygufgu6zsz6xc";
      const days = await Promise.all([
        createDay({
          date: subDays(new Date(), 2),
          firstBlockHeight: 1,
          lastBlockHeight: 100,
          lastBlockHeightYet: 100
        }),
        createDay({
          date: subDays(new Date(), 1),
          firstBlockHeight: 101,
          lastBlockHeight: 200,
          lastBlockHeightYet: 200
        })
      ]);
      const provider = await createProvider({
        owner: providerAddress,
        createdHeight: days[0].lastBlockHeightYet - 1
      });

      const deployment = await createDeployment();

      const deploymentGroup = await createDeploymentGroup({
        deploymentId: deployment.id
      });

      await createLease({
        providerAddress: provider.owner,
        createdHeight: days[0].lastBlockHeightYet - 1,
        closedHeight: null,
        predictedClosedHeight: days[0].lastBlockHeightYet + 1,
        deploymentId: deployment.id,
        deploymentGroupId: deploymentGroup.id,
        state: "active"
      });
      await createLease({
        providerAddress: provider.owner,
        createdHeight: days[0].lastBlockHeightYet - 1,
        closedHeight: null,
        predictedClosedHeight: days[0].lastBlockHeightYet + 1,
        deploymentId: deployment.id,
        deploymentGroupId: deploymentGroup.id,
        state: "active"
      });
      await createLease({
        providerAddress: provider.owner,
        createdHeight: days[1].lastBlockHeightYet - 1,
        closedHeight: null,
        predictedClosedHeight: days[1].lastBlockHeightYet + 1,
        deploymentId: deployment.id,
        deploymentGroupId: deploymentGroup.id,
        state: "active"
      });

      const response = await app.request(`/v1/providers/${providerAddress}/active-leases-graph-data`);

      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data).toEqual({
        currentValue: 1,
        compareValue: 2,
        snapshots: [
          {
            date: days[0].date.toISOString(),
            value: 2
          },
          {
            date: days[1].date.toISOString(),
            value: 1
          }
        ],
        now: { count: 1 },
        compare: { count: 2 }
      });
    });
  });

  async function createProviderWithNodes(nodes: { vendor: string; model: string; vcores: number }[][]) {
    const provider = await createProvider();
    const snapshot = await createProviderSnapshot({ owner: provider.owner, isOnline: true });
    await provider.update({ lastSuccessfulSnapshotId: snapshot.id });

    for (const cpus of nodes) {
      const node = await createProviderSnapshotNode({ snapshotId: snapshot.id });
      await Promise.all(cpus.map(cpu => createProviderSnapshotNodeCpu({ snapshotNodeId: node.id, ...cpu })));
    }

    return provider;
  }

  async function createProviderInRegion(region: string, gpuModels: string[], overrides: Partial<CreationAttributes<Provider>> = {}) {
    const provider = await createProvider(overrides);
    const snapshot = await createProviderSnapshot({ owner: provider.owner, isOnline: true, availableGPU: 4, activeGPU: 2, pendingGPU: 0 });
    await provider.update({ lastSuccessfulSnapshotId: snapshot.id });
    const node = await createProviderSnapshotNode({ snapshotId: snapshot.id });
    await Promise.all([
      ProviderAttribute.create({ provider: provider.owner, key: "location-region", value: region }),
      ...gpuModels.map(name => createProviderSnapshotNodeGpu({ snapshotNodeId: node.id, vendor: "nvidia", name, interface: "SXM", memorySize: "80Gi" }))
    ]);

    return provider;
  }
});
