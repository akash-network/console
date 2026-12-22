import type { AkashBlock, Provider, ProviderSnapshot } from "@akashnetwork/database/dbSchemas/akash";
import { subHours } from "date-fns";
import nock from "nock";
import { container } from "tsyringe";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { FeatureFlags, type FeatureFlagValue } from "@src/core/services/feature-flags/feature-flags";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { DASHBOARD_CONFIG } from "@src/dashboard/providers/config.provider";
import { app, initDb } from "@src/rest-app";

import { createAkashBlock, createDay, createProvider, createProviderSnapshot } from "@test/seeders";
import { createProviderDailyStats } from "@test/seeders/provider-daily-stats.seeder";
import { createInventoryNetworkCapacity, createResourceTotals } from "@test/seeders/provider-inventory-capacity.seeder";
import { interceptProviderInventoryCapacity, interceptProviderInventoryCapacityFailure } from "@test/services/provider-inventory-capacity-intercept";
import { interceptProviderInventoryDailyStats, interceptProviderInventoryFailure } from "@test/services/provider-inventory-daily-stats-intercept";
import { formatUTCDate } from "@test/utils";

describe("Dashboard Data", () => {
  let providers: Provider[];
  let providerSnapshots: ProviderSnapshot[];
  let blocks: AkashBlock[];
  const now = new Date();
  now.setUTCHours(12, 0, 0, 0);
  const yesterday = subHours(now, 24);
  const twoDaysAgo = subHours(now, 48);

  beforeAll(async () => {
    await initDb();

    await Promise.all([
      createDay({
        date: formatUTCDate(twoDaysAgo),
        firstBlockHeight: 1,
        lastBlockHeight: 100,
        lastBlockHeightYet: 100
      }),
      createDay({
        date: formatUTCDate(yesterday),
        firstBlockHeight: 101,
        lastBlockHeight: 200,
        lastBlockHeightYet: 200
      }),
      createDay({
        date: formatUTCDate(now),
        firstBlockHeight: 201,
        lastBlockHeight: 300,
        lastBlockHeightYet: 300
      })
    ]);

    providers = await Promise.all([createProvider({ deletedHeight: null }), createProvider({ deletedHeight: null })]);
    providerSnapshots = await Promise.all([
      createProviderSnapshot({
        owner: providers[0].owner,
        checkDate: twoDaysAgo,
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
        owner: providers[0].owner,
        checkDate: yesterday,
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
      }),
      createProviderSnapshot({
        owner: providers[0].owner,
        checkDate: now,
        isOnline: true,
        isLastSuccessOfDay: true,
        activeCPU: 301,
        activeGPU: 302,
        activeMemory: 303,
        activePersistentStorage: 304,
        activeEphemeralStorage: 305,
        pendingCPU: 306,
        pendingGPU: 307,
        pendingMemory: 308,
        pendingPersistentStorage: 309,
        pendingEphemeralStorage: 310,
        availableCPU: 311,
        availableGPU: 312,
        availableMemory: 313,
        availablePersistentStorage: 314,
        availableEphemeralStorage: 315
      }),
      createProviderSnapshot({
        owner: providers[1].owner,
        checkDate: twoDaysAgo,
        isOnline: true,
        isLastSuccessOfDay: true,
        activeCPU: 401,
        activeGPU: 402,
        activeMemory: 403,
        activePersistentStorage: 404,
        activeEphemeralStorage: 405,
        pendingCPU: 406,
        pendingGPU: 407,
        pendingMemory: 408,
        pendingPersistentStorage: 409,
        pendingEphemeralStorage: 410,
        availableCPU: 411,
        availableGPU: 412,
        availableMemory: 413,
        availablePersistentStorage: 414,
        availableEphemeralStorage: 415
      }),
      createProviderSnapshot({
        owner: providers[1].owner,
        checkDate: yesterday,
        isOnline: true,
        isLastSuccessOfDay: true,
        activeCPU: 501,
        activeGPU: 502,
        activeMemory: 503,
        activePersistentStorage: 504,
        activeEphemeralStorage: 505,
        pendingCPU: 506,
        pendingGPU: 507,
        pendingMemory: 508,
        pendingPersistentStorage: 509,
        pendingEphemeralStorage: 510,
        availableCPU: 511,
        availableGPU: 512,
        availableMemory: 513,
        availablePersistentStorage: 514,
        availableEphemeralStorage: 515
      }),
      createProviderSnapshot({
        owner: providers[1].owner,
        checkDate: now,
        isOnline: true,
        isLastSuccessOfDay: true,
        activeCPU: 601,
        activeGPU: 602,
        activeMemory: 603,
        activePersistentStorage: 604,
        activeEphemeralStorage: 605,
        pendingCPU: 606,
        pendingGPU: 607,
        pendingMemory: 608,
        pendingPersistentStorage: 609,
        pendingEphemeralStorage: 610,
        availableCPU: 611,
        availableGPU: 612,
        availableMemory: 613,
        availablePersistentStorage: 614,
        availableEphemeralStorage: 615
      })
    ]);
    await Promise.all([
      providers[0].update({
        lastSuccessfulSnapshotId: providerSnapshots[2].id
      }),
      providers[1].update({
        lastSuccessfulSnapshotId: providerSnapshots[5].id
      })
    ]);

    blocks = await Promise.all([
      createAkashBlock({
        datetime: twoDaysAgo,
        height: 100
      }),
      createAkashBlock({
        datetime: yesterday,
        height: 200
      }),
      createAkashBlock({
        datetime: now,
        height: 300,
        isProcessed: true
      })
    ]);
  });

  describe("GET /v1/dashboard-data", () => {
    beforeEach(() => {
      enableFlags([]);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      nock.cleanAll();
    });

    it("counts the providers from the chain database while the provider inventory flag is off", async () => {
      const { requests } = interceptProviderInventoryDailyStats({ providerDays: [] });

      const response = await app.request("/v1/dashboard-data");

      const data = (await response.json()) as any;
      expect(data.networkCapacityStats.snapshots.slice(0, 2).map((snapshot: { date: string }) => snapshot.date)).toEqual([
        formatUTCDate(twoDaysAgo) + "T00:00:00.000Z",
        formatUTCDate(yesterday) + "T00:00:00.000Z"
      ]);
      expect(requests).toEqual([]);
    });

    it("counts the providers from provider inventory's daily stats while the flag is on", async () => {
      enableFlags([FeatureFlags.PROVIDER_INVENTORY_GRAPH_DATA]);
      interceptProviderInventoryDailyStats({
        providerDays: [
          createProviderDailyStats({ date: formatUTCDate(twoDaysAgo), providerCount: 80 }),
          createProviderDailyStats({ date: formatUTCDate(yesterday), providerCount: 83 })
        ]
      });

      const response = await app.request("/v1/dashboard-data");

      const data = (await response.json()) as any;
      expect(data.networkCapacityStats).toMatchObject({
        currentValue: 83,
        compareValue: 80,
        snapshots: [
          { date: formatUTCDate(twoDaysAgo) + "T00:00:00.000Z", value: 80 },
          { date: formatUTCDate(yesterday) + "T00:00:00.000Z", value: 83 }
        ]
      });
    });

    it("counts the providers from the chain database when provider inventory fails while the flag is on", async () => {
      enableFlags([FeatureFlags.PROVIDER_INVENTORY_GRAPH_DATA]);
      interceptProviderInventoryFailure();

      const response = await app.request("/v1/dashboard-data");

      const data = (await response.json()) as any;
      expect(data.networkCapacityStats.snapshots.slice(0, 2).map((snapshot: { date: string }) => snapshot.date)).toEqual([
        formatUTCDate(twoDaysAgo) + "T00:00:00.000Z",
        formatUTCDate(yesterday) + "T00:00:00.000Z"
      ]);
    });

    it("sums the network capacity from the chain database while the provider inventory flag is off", async () => {
      const { requests } = interceptProviderInventoryCapacity({ networkCapacity: createInventoryNetworkCapacity({ activeProviderCount: 80 }) });

      const response = await app.request("/v1/dashboard-data");

      const data = (await response.json()) as any;
      expect(data.networkCapacity.activeProviderCount).not.toBe(80);
      expect(requests).toEqual([]);
    });

    it("flattens provider inventory's network capacity while the flag is on", async () => {
      enableFlags([FeatureFlags.PROVIDER_INVENTORY_NETWORK_CAPACITY]);
      interceptProviderInventoryCapacity({
        networkCapacity: createInventoryNetworkCapacity({
          activeProviderCount: 80,
          resources: {
            cpu: createResourceTotals({ active: 1, pending: 2, available: 3 }),
            gpu: createResourceTotals({ active: 4, pending: 5, available: 6 }),
            memory: createResourceTotals({ active: 7, pending: 8, available: 9 }),
            storage: {
              ephemeral: createResourceTotals({ active: 10, pending: 11, available: 12 }),
              persistent: createResourceTotals({ active: 13, pending: 14, available: 15 }),
              total: createResourceTotals({ active: 23, pending: 25, available: 27 })
            }
          }
        })
      });

      const response = await app.request("/v1/dashboard-data");

      const data = (await response.json()) as any;
      expect(data.networkCapacity).toEqual({
        activeProviderCount: 80,
        activeCPU: 1,
        pendingCPU: 2,
        availableCPU: 3,
        totalCPU: 6,
        activeGPU: 4,
        pendingGPU: 5,
        availableGPU: 6,
        totalGPU: 15,
        activeMemory: 7,
        pendingMemory: 8,
        availableMemory: 9,
        totalMemory: 24,
        activeEphemeralStorage: 10,
        pendingEphemeralStorage: 11,
        availableEphemeralStorage: 12,
        totalEphemeralStorage: 33,
        activePersistentStorage: 13,
        pendingPersistentStorage: 14,
        availablePersistentStorage: 15,
        totalPersistentStorage: 42,
        activeStorage: 23,
        pendingStorage: 25,
        availableStorage: 27,
        totalStorage: 75
      });
    });

    it("sums the network capacity from the chain database when provider inventory fails while the flag is on", async () => {
      const chainNetworkCapacity = ((await (await app.request("/v1/dashboard-data")).json()) as any).networkCapacity;
      enableFlags([FeatureFlags.PROVIDER_INVENTORY_NETWORK_CAPACITY]);
      const { requests } = interceptProviderInventoryCapacityFailure();

      const response = await app.request("/v1/dashboard-data");

      const data = (await response.json()) as any;
      expect(data.networkCapacity).toEqual(chainNetworkCapacity);
      expect(requests).toEqual([
        { path: "/v1/network-capacity", query: { graceMinutes: String(container.resolve(DASHBOARD_CONFIG).PROVIDER_UPTIME_GRACE_PERIOD_MINUTES) } }
      ]);
    });

    it("returns data for dashboard", async () => {
      const response = await app.request("/v1/dashboard-data");

      const data = (await response.json()) as any;

      expect(response.status).toBe(200);
      expect(data.now).toEqual(
        expect.objectContaining({
          height: blocks[2].height,
          date: blocks[2].datetime.toISOString(),
          activeLeaseCount: blocks[2].activeLeaseCount,
          totalLeaseCount: blocks[2].totalLeaseCount,
          activeCPU: blocks[2].activeCPU,
          activeGPU: blocks[2].activeGPU,
          activeMemory: blocks[2].activeMemory,
          activeStorage: (blocks[2].activeEphemeralStorage ?? 0) + (blocks[2].activePersistentStorage ?? 0),
          dailyLeaseCount: (blocks[2].totalLeaseCount ?? 0) - (blocks[1].totalLeaseCount ?? 0),
          dailyUAktSpent: (blocks[2].totalUAktSpent ?? 0) - (blocks[1].totalUAktSpent ?? 0),
          dailyUUsdSpent: (blocks[2].totalUUsdSpent ?? 0) - (blocks[1].totalUUsdSpent ?? 0),
          dailyUActSpent:
            (blocks[2].totalUUsdcSpent ?? 0) + (blocks[2].totalUActSpent ?? 0) - (blocks[1].totalUUsdcSpent ?? 0) - (blocks[1].totalUActSpent ?? 0),
          totalUAktSpent: blocks[2].totalUAktSpent,
          totalUUsdSpent: blocks[2].totalUUsdSpent,
          totalUActSpent: (blocks[2].totalUUsdcSpent ?? 0) + (blocks[2].totalUActSpent ?? 0),
          totalUUsdcSpent: (blocks[2].totalUUsdcSpent ?? 0) + (blocks[2].totalUActSpent ?? 0),
          dailyUUsdcSpent:
            (blocks[2].totalUUsdcSpent ?? 0) + (blocks[2].totalUActSpent ?? 0) - (blocks[1].totalUUsdcSpent ?? 0) - (blocks[1].totalUActSpent ?? 0)
        })
      );
      expect(data.compare).toEqual(
        expect.objectContaining({
          height: blocks[1].height,
          date: blocks[1].datetime.toISOString(),
          activeLeaseCount: blocks[1].activeLeaseCount,
          totalLeaseCount: blocks[1].totalLeaseCount,
          activeCPU: blocks[1].activeCPU,
          activeGPU: blocks[1].activeGPU,
          activeMemory: blocks[1].activeMemory,
          activeStorage: (blocks[1].activeEphemeralStorage ?? 0) + (blocks[1].activePersistentStorage ?? 0),
          dailyLeaseCount: (blocks[1].totalLeaseCount ?? 0) - (blocks[0].totalLeaseCount ?? 0),
          dailyUAktSpent: (blocks[1].totalUAktSpent ?? 0) - (blocks[0].totalUAktSpent ?? 0),
          dailyUUsdSpent: (blocks[1].totalUUsdSpent ?? 0) - (blocks[0].totalUUsdSpent ?? 0),
          dailyUActSpent:
            (blocks[1].totalUUsdcSpent ?? 0) + (blocks[1].totalUActSpent ?? 0) - (blocks[0].totalUUsdcSpent ?? 0) - (blocks[0].totalUActSpent ?? 0),
          totalUAktSpent: blocks[1].totalUAktSpent,
          totalUUsdSpent: blocks[1].totalUUsdSpent,
          totalUActSpent: (blocks[1].totalUUsdcSpent ?? 0) + (blocks[1].totalUActSpent ?? 0),
          totalUUsdcSpent: (blocks[1].totalUUsdcSpent ?? 0) + (blocks[1].totalUActSpent ?? 0),
          dailyUUsdcSpent:
            (blocks[1].totalUUsdcSpent ?? 0) + (blocks[1].totalUActSpent ?? 0) - (blocks[0].totalUUsdcSpent ?? 0) - (blocks[0].totalUActSpent ?? 0)
        })
      );
    });
  });

  function enableFlags(flags: FeatureFlagValue[]) {
    vi.spyOn(container.resolve(FeatureFlagsService), "isEnabled").mockImplementation(flag => flags.includes(flag));
  }
});
