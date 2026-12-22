import { Source } from "@akashnetwork/chain-sdk/private-types/akash.v1";
import { MsgCreateBid } from "@akashnetwork/chain-sdk/private-types/akash.v1beta5";
import type { ProviderSnapshotNodeGPU } from "@akashnetwork/database/dbSchemas/akash";
import type { Provider } from "@akashnetwork/database/dbSchemas/akash";
import type { ProviderSnapshot, ProviderSnapshotNode } from "@akashnetwork/database/dbSchemas/akash";
import type { Day, Transaction } from "@akashnetwork/database/dbSchemas/base";
import { faker } from "@faker-js/faker";
import { sub } from "date-fns";
import nock from "nock";
import { container } from "tsyringe";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CORE_CONFIG } from "@src/core/providers/config.provider";
import { FeatureFlags, type FeatureFlagValue } from "@src/core/services/feature-flags/feature-flags";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import type { ListGpuResponse } from "@src/gpu/http-schemas/gpu.schema";
import type { GpuSupplyResponse } from "@src/gpu/http-schemas/gpu-market.schema";
import { GPU_CONFIG } from "@src/gpu/providers/config.provider";
import { app, initDb } from "@src/rest-app";

import {
  createAkashAddress,
  createAkashBlock,
  createAkashMessage,
  createDay,
  createDeployment,
  createDeploymentGroup,
  createDeploymentGroupResource,
  createProvider,
  createProviderSnapshot,
  createProviderSnapshotNode,
  createProviderSnapshotNodeGpu,
  createTransaction
} from "@test/seeders";
import { createGpuDailyStats } from "@test/seeders/provider-daily-stats.seeder";
import { createInventoryGpuDevice, createInventoryGpuNode } from "@test/seeders/provider-inventory-capacity.seeder";
import { interceptProviderInventoryCapacity, interceptProviderInventoryCapacityFailure } from "@test/services/provider-inventory-capacity-intercept";
import { interceptProviderInventoryDailyStats, interceptProviderInventoryFailure } from "@test/services/provider-inventory-daily-stats-intercept";
import { formatUTCDate } from "@test/utils";

describe("GPU API", () => {
  const now = new Date();
  now.setUTCHours(12, 0, 0, 0);
  const date = formatUTCDate(now);
  const beforeDefaultWindow = sub(now, { days: 45 });
  const dateBeforeDefaultWindow = formatUTCDate(beforeDefaultWindow);

  afterAll(async () => {
    nock.cleanAll();
  });

  describe("GET /v1/gpu", () => {
    it(`returns GPU data with no filters`, async () => {
      const { expectedVendors } = await setup();

      const response = await app.request(`/v1/gpu`);

      expect(response.status).toBe(200);
      const data = (await response.json()) as ListGpuResponse;

      expect(data.gpus.total.allocatable).toBe(30);
      expect(data.gpus.total.allocated).toBe(15);
      expect(data.gpus.details).toEqual(expectedVendors);
    });

    it(`returns GPU data when filtering by vendor`, async () => {
      const { expectedVendors } = await setup();

      const response = await app.request(`/v1/gpu?vendor=nvidia`);

      expect(response.status).toBe(200);
      const data = (await response.json()) as ListGpuResponse;

      expect(data.gpus.total.allocatable).toBe(6);
      expect(data.gpus.total.allocated).toBe(3);
      expect(data.gpus.details).toEqual({
        nvidia: expectedVendors?.nvidia
      });
    });

    it(`returns GPU data when filtering by model`, async () => {
      const { expectedVendors } = await setup();

      const response = await app.request(`/v1/gpu?model=gpu0`);

      expect(response.status).toBe(200);
      const data = (await response.json()) as ListGpuResponse;

      expect(data.gpus.total.allocatable).toBe(2);
      expect(data.gpus.total.allocated).toBe(1);
      expect(data.gpus.details).toEqual({
        nvidia: [expectedVendors?.nvidia[0]]
      });
    });

    it(`returns GPU data when filtering by memory size`, async () => {
      const { expectedVendors } = await setup();

      const response = await app.request(`/v1/gpu?memory_size=2048`);

      expect(response.status).toBe(200);
      const data = (await response.json()) as ListGpuResponse;

      expect(data.gpus.total.allocatable).toBe(4);
      expect(data.gpus.total.allocated).toBe(2);
      expect(data.gpus.details).toEqual({
        nvidia: [expectedVendors?.nvidia[1]]
      });
    });

    it(`returns GPU data when filtering by provider address`, async () => {
      const { providers, expectedVendors } = await setup();

      const response = await app.request(`/v1/gpu?provider=${providers?.[0].owner}`);

      expect(response.status).toBe(200);
      const data = (await response.json()) as ListGpuResponse;

      expect(data.gpus.total.allocatable).toBe(6);
      expect(data.gpus.total.allocated).toBe(3);
      expect(data.gpus.details).toEqual({
        nvidia: expectedVendors?.nvidia
      });
    });

    it(`returns GPU data when filtering by provider hostURI`, async () => {
      const { providers, expectedVendors } = await setup();

      const response = await app.request(`/v1/gpu?provider=${providers?.[1].hostUri}`);

      expect(response.status).toBe(200);
      const data = (await response.json()) as ListGpuResponse;

      expect(data.gpus.total.allocatable).toBe(24);
      expect(data.gpus.total.allocated).toBe(12);
      expect(data.gpus.details).toEqual({
        amd: expectedVendors?.amd
      });
    });
  });

  describe("GET /v1/gpu-models", () => {
    it("returns GPU model data", async () => {
      nock("https://raw.githubusercontent.com")
        .get("/akash-network/provider-configs/main/devices/pcie/gpus.json")
        .reply(200, {
          "10de": {
            name: "nvidia",
            devices: {
              "2235": {
                name: "a40",
                interface: "PCIe",
                memory_size: "48Gi"
              },
              "20b1": {
                name: "a100",
                interface: "PCIe",
                memory_size: "40Gi"
              },
              "20f1": {
                name: "a100",
                interface: "PCIe",
                memory_size: "40Gi"
              }
            }
          },
          "1002": {
            name: "amd",
            devices: {
              "66a1": {
                name: "mi60",
                interface: "PCIe",
                memory_size: "32Gi"
              },
              "738c": {
                name: "mi100",
                interface: "PCIe",
                memory_size: "32Gi"
              }
            }
          }
        });

      const response = await app.request(`/v1/gpu-models`);

      expect(response.status).toBe(200);
      const data = await response.json();

      expect(data).toEqual([
        {
          name: "amd",
          displayName: "AMD",
          models: [
            {
              name: "mi60",
              displayName: "MI60",
              memory: ["32Gi"],
              interface: ["pcie"]
            },
            {
              name: "mi100",
              displayName: "MI100",
              memory: ["32Gi"],
              interface: ["pcie"]
            }
          ]
        },
        {
          name: "nvidia",
          displayName: "NVIDIA",
          models: [
            {
              name: "a40",
              displayName: "A40",
              memory: ["48Gi"],
              interface: ["pcie"]
            },
            {
              name: "a100",
              displayName: "A100",
              memory: ["40Gi"],
              interface: ["pcie"]
            }
          ]
        }
      ]);
    });
  });

  describe("GET /v1/gpu-breakdown", () => {
    const todayRows = [
      { date: `${date}T00:00:00.000Z`, vendor: "amd", model: "gpu2", providerCount: 1, nodeCount: 1, totalGpus: 1, leasedGpus: 1, gpuUtilization: 100 },
      { date: `${date}T00:00:00.000Z`, vendor: "amd", model: "gpu3", providerCount: 1, nodeCount: 1, totalGpus: 1, leasedGpus: 1, gpuUtilization: 100 },
      { date: `${date}T00:00:00.000Z`, vendor: "nvidia", model: "gpu0", providerCount: 1, nodeCount: 1, totalGpus: 1, leasedGpus: 1, gpuUtilization: 100 },
      { date: `${date}T00:00:00.000Z`, vendor: "nvidia", model: "gpu1", providerCount: 1, nodeCount: 1, totalGpus: 1, leasedGpus: 1, gpuUtilization: 100 }
    ];
    const rowBeforeDefaultWindow = {
      date: `${dateBeforeDefaultWindow}T00:00:00.000Z`,
      vendor: "nvidia",
      model: "gpu0",
      providerCount: 1,
      nodeCount: 1,
      totalGpus: 2,
      leasedGpus: 1,
      gpuUtilization: 50
    };

    beforeEach(() => {
      enableFlags([]);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      nock.cleanAll();
    });

    it("returns the last 30 days of GPU breakdown data by default", async () => {
      await setup();

      const response = await app.request(`/v1/gpu-breakdown`);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(todayRows);
    });

    it("returns GPU breakdown data for the requested date range", async () => {
      await setup();

      const response = await app.request(`/v1/gpu-breakdown?startDate=${dateBeforeDefaultWindow}&endDate=${dateBeforeDefaultWindow}`);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual([rowBeforeDefaultWindow]);
    });

    it("filters GPU breakdown data by vendor", async () => {
      await setup();

      const response = await app.request(`/v1/gpu-breakdown?vendor=AMD`);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(todayRows.filter(row => row.vendor === "amd"));
    });

    it("filters GPU breakdown data by model across the requested date range", async () => {
      await setup();

      const response = await app.request(`/v1/gpu-breakdown?model=gpu0&startDate=${dateBeforeDefaultWindow}&endDate=${date}`);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual([rowBeforeDefaultWindow, ...todayRows.filter(row => row.model === "gpu0")]);
    });

    it("rejects a date range wider than 366 days", async () => {
      await setup();

      const response = await app.request(`/v1/gpu-breakdown?startDate=2024-01-01&endDate=2025-01-01`);

      expect(response.status).toBe(400);
    });

    it("rejects a startDate after the endDate", async () => {
      await setup();

      const response = await app.request(`/v1/gpu-breakdown?startDate=${date}&endDate=${dateBeforeDefaultWindow}`);

      expect(response.status).toBe(400);
    });

    it("keeps reading the chain database while the provider inventory flag is off", async () => {
      await setup();
      const { requests } = interceptProviderInventoryDailyStats({ gpuRows: [] });

      const response = await app.request(`/v1/gpu-breakdown`);

      expect(await response.json()).toEqual(todayRows);
      expect(requests).toEqual([]);
    });

    it("serves the breakdown from provider inventory's gpu daily stats in the legacy shape while the flag is on", async () => {
      await setup();
      enableFlags([FeatureFlags.PROVIDER_INVENTORY_GPU_BREAKDOWN]);
      const { requests } = interceptProviderInventoryDailyStats({
        gpuRows: [
          createGpuDailyStats({ date, vendor: "nvidia", model: "h100", providerCount: 3, nodeCount: 5, totalGpus: 40, leasedGpus: 25, utilization: 62.5 }),
          createGpuDailyStats({ date: dateBeforeDefaultWindow, vendor: "nvidia", model: "h100" })
        ]
      });

      const response = await app.request(`/v1/gpu-breakdown?vendor=nvidia&model=h100`);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual([
        { date: `${date}T00:00:00.000Z`, vendor: "nvidia", model: "h100", providerCount: 3, nodeCount: 5, totalGpus: 40, leasedGpus: 25, gpuUtilization: 62.5 }
      ]);
      expect(requests).toEqual([
        { path: "/v1/gpu-daily-stats", query: { from: formatUTCDate(sub(now, { days: 29 })), to: date, vendor: "nvidia", model: "h100" } }
      ]);
    });

    it("falls back to the chain database when provider inventory fails while the flag is on", async () => {
      await setup();
      enableFlags([FeatureFlags.PROVIDER_INVENTORY_GPU_BREAKDOWN]);
      interceptProviderInventoryFailure();

      const response = await app.request(`/v1/gpu-breakdown`);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(todayRows);
    });

    function enableFlags(flags: FeatureFlagValue[]) {
      vi.spyOn(container.resolve(FeatureFlagsService), "isEnabled").mockImplementation(flag => flags.includes(flag));
    }
  });

  describe("GET /v1/gpu-prices", () => {
    it("returns GPU pricing information", async () => {
      await setup();

      const response = await app.request(`/v1/gpu-prices`);

      expect(response.status).toBe(200);
      const data = await response.json();

      expect(data).toEqual({
        availability: {
          total: 30,
          available: 15
        },
        models: [
          {
            vendor: "amd",
            model: "gpu2",
            ram: "4096",
            interface: "pcie",
            availability: {
              total: 8,
              available: 4
            },
            providerAvailability: {
              total: 1,
              available: 1
            },
            price: null,
            priceUakt: null
          },
          {
            vendor: "amd",
            model: "gpu3",
            ram: "8192",
            interface: "sxm",
            availability: {
              total: 16,
              available: 8
            },
            providerAvailability: {
              total: 1,
              available: 1
            },
            price: {
              currency: "USD",
              min: 1.2,
              max: 1.2,
              avg: 1.2,
              weightedAverage: 1.2,
              med: 1.2
            },
            priceUakt: {
              currency: "uakt",
              min: 1200000,
              max: 1200000,
              avg: 1200000,
              weightedAverage: 1200000,
              med: 1200000
            }
          },
          {
            vendor: "nvidia",
            model: "gpu0",
            ram: "1024",
            interface: "pcie",
            availability: {
              total: 2,
              available: 1
            },
            providerAvailability: {
              total: 1,
              available: 1
            },
            price: {
              currency: "USD",
              min: 0.6,
              max: 0.6,
              avg: 0.6,
              weightedAverage: 0.6,
              med: 0.6
            },
            priceUakt: {
              currency: "uakt",
              min: 600000,
              max: 600000,
              avg: 600000,
              weightedAverage: 600000,
              med: 600000
            }
          },
          {
            vendor: "nvidia",
            model: "gpu1",
            ram: "2048",
            interface: "sxm",
            availability: {
              total: 4,
              available: 2
            },
            providerAvailability: {
              total: 1,
              available: 1
            },
            price: null,
            priceUakt: null
          }
        ]
      });
    });
  });

  describe("GET /internal/gpu-supply", () => {
    it("lists each gpu variant with only the providers that bid on it", async () => {
      const { providers } = await setup();

      const response = await app.request("/internal/gpu-supply", {
        headers: { "x-console-internal-token": container.resolve(CORE_CONFIG).INTERNAL_API_TOKEN ?? "" }
      });

      expect(response.status).toBe(200);
      const { data } = (await response.json()) as GpuSupplyResponse;
      expect(data.map(variant => [variant.vendor, variant.model, variant.providers.map(provider => [provider.owner, provider.bestBid.usdPerGpuHour])])).toEqual(
        [
          ["amd", "gpu2", []],
          ["amd", "gpu3", [[providers?.[1].owner, 1.2]]],
          ["nvidia", "gpu0", [[providers?.[0].owner, 0.6]]],
          ["nvidia", "gpu1", []]
        ]
      );
    });
  });

  describe("when provider inventory serves the gpus", () => {
    const gpu0Price = { currency: "USD", min: 0.6, max: 0.6, avg: 0.6, weightedAverage: 0.6, med: 0.6 };
    const gpu0PriceUakt = { currency: "uakt", min: 600000, max: 600000, avg: 600000, weightedAverage: 600000, med: 600000 };

    beforeEach(() => {
      enableFlags([]);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      nock.cleanAll();
    });

    it("keeps listing gpus from the chain database while the flag is off", async () => {
      await setup();
      const { requests } = interceptProviderInventoryCapacity({ gpuNodes: [createInventoryGpuNode()] });

      const response = await app.request("/v1/gpu");

      expect(((await response.json()) as ListGpuResponse).gpus.total).toEqual({ allocatable: 30, allocated: 15 });
      expect(requests).toEqual([]);
    });

    it("lists provider inventory's gpu nodes in the legacy shape while the flag is on", async () => {
      await setup();
      enableFlags([FeatureFlags.PROVIDER_INVENTORY_GPUS]);
      const { requests } = interceptProviderInventoryCapacity({
        gpuNodes: [
          createInventoryGpuNode({
            gpuAllocatable: 8,
            gpuAllocated: 9,
            gpus: [createInventoryGpuDevice({ vendor: "nvidia", name: "h100", interface: "sxm5", memorySize: "80Gi" })]
          }),
          createInventoryGpuNode({ gpuAllocatable: 2, gpuAllocated: 0, gpus: [] })
        ]
      });

      const response = await app.request("/v1/gpu");

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        gpus: {
          total: { allocatable: 10, allocated: 9 },
          details: {
            nvidia: [{ model: "h100", ram: "80Gi", interface: "sxm5", allocatable: 8, allocated: 9 }],
            "<UNKNOWN>": [{ model: null, ram: null, interface: null, allocatable: 2, allocated: 0 }]
          }
        }
      });
      expect(requests).toEqual([
        { path: "/v1/gpu-nodes", query: { graceMinutes: String(container.resolve(GPU_CONFIG).PROVIDER_UPTIME_GRACE_PERIOD_MINUTES) } }
      ]);
    });

    it("filters provider inventory's gpu nodes by provider and model while the flag is on", async () => {
      const { providers } = await setup();
      enableFlags([FeatureFlags.PROVIDER_INVENTORY_GPUS]);
      const a100 = createInventoryGpuDevice({ vendor: "nvidia", name: "a100", interface: "pcie", memorySize: "40Gi" });
      interceptProviderInventoryCapacity({
        gpuNodes: [
          createInventoryGpuNode({ owner: providers?.[0].owner, gpuAllocatable: 4, gpuAllocated: 1, gpus: [a100] }),
          createInventoryGpuNode({ owner: providers?.[0].owner, gpuAllocatable: 4, gpuAllocated: 0, gpus: [createInventoryGpuDevice({ name: "h100" })] }),
          createInventoryGpuNode({ gpuAllocatable: 8, gpuAllocated: 0, gpus: [a100] })
        ]
      });

      const response = await app.request(`/v1/gpu?provider=${providers?.[0].owner}&model=a100`);

      expect(await response.json()).toEqual({
        gpus: {
          total: { allocatable: 4, allocated: 1 },
          details: { nvidia: [{ model: "a100", ram: "40Gi", interface: "pcie", allocatable: 4, allocated: 1 }] }
        }
      });
    });

    it("falls back to the chain database's gpu list when provider inventory fails while the flag is on", async () => {
      const { expectedVendors } = await setup();
      enableFlags([FeatureFlags.PROVIDER_INVENTORY_GPUS]);
      const { requests } = interceptProviderInventoryCapacityFailure();

      const response = await app.request("/v1/gpu");

      expect(response.status).toBe(200);
      expect(((await response.json()) as ListGpuResponse).gpus).toEqual({ total: { allocatable: 30, allocated: 15 }, details: expectedVendors });
      expect(requests).toEqual([
        { path: "/v1/gpu-nodes", query: { graceMinutes: String(container.resolve(GPU_CONFIG).PROVIDER_UPTIME_GRACE_PERIOD_MINUTES) } }
      ]);
    });

    it("prices provider inventory's gpus with the on-chain bids of the newest owner of each host while the flag is on", async () => {
      const { providers } = await setup();
      enableFlags([FeatureFlags.PROVIDER_INVENTORY_GPUS]);
      interceptProviderInventoryCapacity({
        gpuNodes: [
          createInventoryGpuNode({
            owner: createAkashAddress(),
            hostUri: providers?.[0].hostUri,
            gpuAllocatable: 3,
            gpuAllocated: 5,
            gpus: [createInventoryGpuDevice({ vendor: "nvidia", name: "gpu0", interface: "pcie", memorySize: "1024" })]
          })
        ]
      });

      const response = await app.request("/v1/gpu-prices");

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        availability: { total: 3, available: 0 },
        models: [
          {
            vendor: "nvidia",
            model: "gpu0",
            ram: "1024",
            interface: "pcie",
            availability: { total: 3, available: 0 },
            providerAvailability: { total: 1, available: 0 },
            price: gpu0Price,
            priceUakt: gpu0PriceUakt
          }
        ]
      });
    });

    it("falls back to the chain database's gpu prices when provider inventory fails while the flag is on", async () => {
      await setup();
      enableFlags([FeatureFlags.PROVIDER_INVENTORY_GPUS]);
      interceptProviderInventoryCapacityFailure();

      const response = await app.request("/v1/gpu-prices");

      expect(response.status).toBe(200);
      expect((await response.json()) as { availability: unknown }).toMatchObject({ availability: { total: 30, available: 15 } });
    });

    it("lists provider inventory's gpu supply with the providers that bid on it while the flag is on", async () => {
      const { providers } = await setup();
      enableFlags([FeatureFlags.PROVIDER_INVENTORY_GPUS]);
      interceptProviderInventoryCapacity({
        gpuNodes: [
          createInventoryGpuNode({
            owner: providers?.[0].owner,
            hostUri: providers?.[0].hostUri,
            gpuAllocatable: 2,
            gpuAllocated: 0,
            gpus: [createInventoryGpuDevice({ vendor: "nvidia", name: "gpu0", interface: "pcie", memorySize: "1024" })]
          })
        ]
      });

      const response = await app.request("/internal/gpu-supply", {
        headers: { "x-console-internal-token": container.resolve(CORE_CONFIG).INTERNAL_API_TOKEN ?? "" }
      });

      expect(response.status).toBe(200);
      const { data } = (await response.json()) as GpuSupplyResponse;
      expect(
        data.map(variant => [variant.vendor, variant.model, variant.allocatable, variant.providers.map(provider => [provider.owner, provider.available])])
      ).toEqual([["nvidia", "gpu0", 2, [[providers?.[0].owner, 2]]]]);
    });

    function enableFlags(flags: FeatureFlagValue[]) {
      vi.spyOn(container.resolve(FeatureFlagsService), "isEnabled").mockImplementation(flag => flags.includes(flag));
    }
  });

  const testData: {
    day?: Day;
    providers?: Provider[];
    providerSnapshots?: ProviderSnapshot[];
    providerSnapshotNodes?: ProviderSnapshotNode[];
    providerSnapshotNodeGpus?: ProviderSnapshotNodeGPU[];
    expectedVendors?: Record<
      string,
      {
        model: string;
        ram: string;
        interface: string;
        allocatable: number;
        allocated: number;
      }[]
    >;
    transactions?: Transaction[];
  } = {};
  let isDbInitialized = false;

  async function seedGpuSnapshotBeforeDefaultWindow(owner: string) {
    await createDay({
      date: dateBeforeDefaultWindow,
      aktPrice: 1,
      firstBlockHeight: 1000,
      lastBlockHeight: 1100,
      lastBlockHeightYet: 1100
    });
    const snapshot = await createProviderSnapshot({
      owner,
      checkDate: beforeDefaultWindow,
      isOnline: true,
      isLastSuccessOfDay: true
    });
    const node = await createProviderSnapshotNode({
      snapshotId: snapshot.id,
      name: "GPU 0",
      gpuAllocatable: 2,
      gpuAllocated: 1
    });
    await Promise.all(
      ["pcie", "sxm"].map(gpuInterface =>
        createProviderSnapshotNodeGpu({
          snapshotNodeId: node.id,
          vendor: "nvidia",
          name: "gpu0",
          modelId: faker.string.alpha(10),
          interface: gpuInterface,
          memorySize: 1024
        })
      )
    );
  }

  async function setup() {
    if (isDbInitialized) {
      return testData;
    }

    await initDb();

    testData.day = await createDay({
      date,
      aktPrice: 1,
      firstBlockHeight: 1,
      lastBlockHeight: 100,
      lastBlockHeightYet: 100
    });

    testData.providers = await Promise.all([
      createProvider({
        isOnline: true
      }),
      createProvider({
        isOnline: true
      })
    ]);
    testData.providerSnapshots = await Promise.all([
      createProviderSnapshot({
        owner: testData.providers[0].owner,
        checkDate: now,
        isOnline: true,
        isLastSuccessOfDay: true,
        activeCPU: 101,
        activeGPU: 102,
        activeMemory: 103,
        activePersistentStorage: 104,
        activeEphemeralStorage: 105,
        pendingCPU: 106,
        pendingGPU: 107,
        pendingMemory: 108,
        pendingPersistentStorage: 109,
        pendingEphemeralStorage: 110,
        availableCPU: 111,
        availableGPU: 112,
        availableMemory: 113,
        availablePersistentStorage: 114,
        availableEphemeralStorage: 115
      }),
      createProviderSnapshot({
        owner: testData.providers[1].owner,
        checkDate: now,
        isOnline: true,
        isLastSuccessOfDay: true,
        activeCPU: 201,
        activeGPU: 202,
        activeMemory: 203,
        activePersistentStorage: 204,
        activeEphemeralStorage: 205,
        pendingCPU: 206,
        pendingGPU: 207,
        pendingMemory: 208,
        pendingPersistentStorage: 209,
        pendingEphemeralStorage: 210,
        availableCPU: 211,
        availableGPU: 212,
        availableMemory: 213,
        availablePersistentStorage: 214,
        availableEphemeralStorage: 215
      })
    ]);

    testData.providerSnapshotNodes = await Promise.all([
      createProviderSnapshotNode({
        snapshotId: testData.providerSnapshots[0].id,
        name: "GPU 1",
        gpuAllocatable: 2,
        gpuAllocated: 1
      }),
      createProviderSnapshotNode({
        snapshotId: testData.providerSnapshots[0].id,
        name: "GPU 2",
        gpuAllocatable: 4,
        gpuAllocated: 2
      }),
      createProviderSnapshotNode({
        snapshotId: testData.providerSnapshots[1].id,
        name: "GPU 3",
        gpuAllocatable: 8,
        gpuAllocated: 4
      }),
      createProviderSnapshotNode({
        snapshotId: testData.providerSnapshots[1].id,
        name: "GPU 4",
        gpuAllocatable: 16,
        gpuAllocated: 8
      })
    ]);

    testData.providerSnapshotNodeGpus = await Promise.all([
      createProviderSnapshotNodeGpu({
        snapshotNodeId: testData.providerSnapshotNodes[0].id,
        vendor: "nvidia",
        name: "gpu0",
        modelId: faker.string.alpha(10),
        interface: "pcie",
        memorySize: 1024
      }),
      createProviderSnapshotNodeGpu({
        snapshotNodeId: testData.providerSnapshotNodes[1].id,
        vendor: "nvidia",
        name: "gpu1",
        modelId: faker.string.alpha(10),
        interface: "sxm",
        memorySize: 2048
      }),
      createProviderSnapshotNodeGpu({
        snapshotNodeId: testData.providerSnapshotNodes[2].id,
        vendor: "amd",
        name: "gpu2",
        modelId: faker.string.alpha(10),
        interface: "pcie",
        memorySize: 4096
      }),
      createProviderSnapshotNodeGpu({
        snapshotNodeId: testData.providerSnapshotNodes[3].id,
        vendor: "amd",
        name: "gpu3",
        modelId: faker.string.alpha(10),
        interface: "sxm",
        memorySize: 8192
      })
    ]);

    testData.expectedVendors = {
      nvidia: [
        {
          model: testData.providerSnapshotNodeGpus[0].name,
          ram: "1024",
          interface: testData.providerSnapshotNodeGpus[0].interface,
          allocatable: 2,
          allocated: 1
        },
        {
          model: testData.providerSnapshotNodeGpus[1].name,
          ram: "2048",
          interface: testData.providerSnapshotNodeGpus[1].interface,
          allocatable: 4,
          allocated: 2
        }
      ],
      amd: [
        {
          model: testData.providerSnapshotNodeGpus[2].name,
          ram: "4096",
          interface: testData.providerSnapshotNodeGpus[2].interface,
          allocatable: 8,
          allocated: 4
        },
        {
          model: testData.providerSnapshotNodeGpus[3].name,
          ram: "8192",
          interface: testData.providerSnapshotNodeGpus[3].interface,
          allocatable: 16,
          allocated: 8
        }
      ]
    };

    await Promise.all([
      testData.providers[0].update({
        lastSuccessfulSnapshotId: testData.providerSnapshots[0].id
      }),
      testData.providers[1].update({
        lastSuccessfulSnapshotId: testData.providerSnapshots[1].id
      })
    ]);

    await seedGpuSnapshotBeforeDefaultWindow(testData.providers[0].owner);

    const block = await createAkashBlock({
      dayId: testData.day.id,
      datetime: now,
      height: 100
    });

    const deployments = await Promise.all([
      createDeployment({
        owner: testData.providers[0].owner,
        createdHeight: block.height,
        dseq: "1"
      }),
      createDeployment({
        owner: testData.providers[1].owner,
        createdHeight: block.height,
        dseq: "2"
      })
    ]);
    const deploymentGroups = await Promise.all([
      createDeploymentGroup({
        deploymentId: deployments[0].id
      }),
      createDeploymentGroup({
        deploymentId: deployments[1].id
      })
    ]);
    await Promise.all([
      createDeploymentGroupResource({
        deploymentGroupId: deploymentGroups[0].id,
        gpuUnits: 1
      }),
      createDeploymentGroupResource({
        deploymentGroupId: deploymentGroups[1].id,
        gpuUnits: 1
      })
    ]);

    testData.transactions = await Promise.all([
      createTransaction({
        height: block.height
      }),
      createTransaction({
        height: block.height
      })
    ]);
    await Promise.all([
      createAkashMessage({
        type: `/${MsgCreateBid.$type}`,
        txId: testData.transactions[0].id,
        height: block.height,
        data: Buffer.from(
          MsgCreateBid.encode(
            MsgCreateBid.fromPartial({
              id: {
                owner: testData.providers[0].owner,
                dseq: 1,
                oseq: 1,
                gseq: 1,
                provider: testData.providers[0].owner
              },
              price: {
                amount: "1000",
                denom: "uakt"
              },
              resourcesOffer: [
                {
                  resources: {
                    cpu: {
                      units: {
                        val: BigInt("1000000")
                      }
                    },
                    memory: {
                      quantity: {
                        val: BigInt("1024")
                      }
                    },
                    storage: [
                      {
                        quantity: {
                          val: BigInt("1024")
                        }
                      }
                    ],
                    gpu: {
                      attributes: [
                        {
                          key: `vendor/nvidia/model/gpu0/ram/1024/interface/pcie`,
                          value: "true"
                        }
                      ],
                      units: {
                        val: BigInt("2")
                      }
                    }
                  }
                }
              ],
              deposit: {
                amount: {
                  amount: "1000",
                  denom: "uakt"
                },
                sources: [Source.balance]
              }
            })
          ).finish()
        ),
        relatedDeploymentId: deployments[0].id
      }),
      createAkashMessage({
        type: `/${MsgCreateBid.$type}`,
        txId: testData.transactions[1].id,
        height: block.height,
        data: Buffer.from(
          MsgCreateBid.encode(
            MsgCreateBid.fromPartial({
              id: {
                owner: testData.providers[1].owner,
                dseq: 2,
                oseq: 1,
                gseq: 1,
                provider: testData.providers[1].owner
              },
              price: {
                amount: "2000",
                denom: "uakt"
              },
              resourcesOffer: [
                {
                  resources: {
                    cpu: {
                      units: {
                        val: BigInt("1000000")
                      }
                    },
                    memory: {
                      quantity: {
                        val: BigInt("1024")
                      }
                    },
                    storage: [
                      {
                        quantity: {
                          val: BigInt("1024")
                        }
                      }
                    ],
                    gpu: {
                      attributes: [
                        {
                          key: "vendor/amd/model/gpu3/ram/8192/interface/sxm",
                          value: "true"
                        }
                      ],
                      units: {
                        val: BigInt("2")
                      }
                    }
                  }
                }
              ],
              deposit: {
                amount: {
                  amount: "1000",
                  denom: "uakt"
                },
                sources: [Source.balance]
              }
            })
          ).finish()
        ),
        relatedDeploymentId: deployments[1].id
      })
    ]);

    isDbInitialized = true;

    return testData;
  }
});
