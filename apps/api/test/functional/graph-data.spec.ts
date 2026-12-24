import type { Provider, ProviderSnapshot } from "@akashnetwork/database/dbSchemas/akash";
import { subDays } from "date-fns";
import nock from "nock";
import { container } from "tsyringe";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { FeatureFlags, type FeatureFlagValue } from "@src/core/services/feature-flags/feature-flags";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { FrozenWalletDayRepository } from "@src/dashboard/repositories/frozen-wallet-day/frozen-wallet-day.repository";
import { TrialCreditSpendDayRepository } from "@src/dashboard/repositories/trial-credit-spend-day/trial-credit-spend-day.repository";
import { AuthorizedGraphDataNames } from "@src/dashboard/services/stats/stats.types";
import { app, initDb } from "@src/rest-app";

import {
  createAkashBlock,
  createDay,
  createProvider,
  createProviderSnapshot,
  createProviderSnapshotNode,
  createProviderSnapshotNodeGpu,
  createSinkTotalsSnapshot,
  createSinkTransfer
} from "@test/seeders";
import { createProviderDailyStats } from "@test/seeders/provider-daily-stats.seeder";
import { interceptProviderInventoryDailyStats, interceptProviderInventoryFailure } from "@test/services/provider-inventory-daily-stats-intercept";
import { formatUTCDate } from "@test/utils";

describe("Graph Data", () => {
  let providers: Provider[];
  let providerSnapshots: ProviderSnapshot[];
  const date = new Date();
  date.setUTCHours(12, 0, 0, 0);
  const yesterday = subDays(date, 1);
  const twoDaysAgo = subDays(date, 2);
  const threeDaysAgo = subDays(date, 3);

  beforeAll(async () => {
    await initDb();

    await Promise.all([
      createDay({
        date: formatUTCDate(threeDaysAgo),
        firstBlockHeight: 1,
        lastBlockHeight: 100,
        lastBlockHeightYet: 100
      }),
      createDay({
        date: formatUTCDate(twoDaysAgo),
        firstBlockHeight: 101,
        lastBlockHeight: 200,
        lastBlockHeightYet: 200
      }),
      createDay({
        date: formatUTCDate(yesterday),
        firstBlockHeight: 201,
        lastBlockHeight: 300,
        lastBlockHeightYet: 300
      })
    ]);

    providers = await Promise.all([createProvider(), createProvider()]);
    providerSnapshots = await Promise.all([
      createProviderSnapshot({
        owner: providers[0].owner,
        checkDate: threeDaysAgo,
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
        checkDate: twoDaysAgo,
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
        checkDate: yesterday,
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
      })
    ]);

    const providerSnapshotNodes = await Promise.all([
      createProviderSnapshotNode({
        snapshotId: providerSnapshots[0].id,
        name: "GPU 1",
        gpuAllocatable: 100,
        gpuAllocated: 50
      }),
      createProviderSnapshotNode({
        snapshotId: providerSnapshots[1].id,
        name: "GPU 1",
        gpuAllocatable: 100,
        gpuAllocated: 50
      }),
      createProviderSnapshotNode({
        snapshotId: providerSnapshots[2].id,
        name: "GPU 1",
        gpuAllocatable: 100,
        gpuAllocated: 50
      })
    ]);

    await Promise.all([
      createProviderSnapshotNodeGpu({
        snapshotNodeId: providerSnapshotNodes[0].id,
        name: "GPU 1"
      }),
      createProviderSnapshotNodeGpu({
        snapshotNodeId: providerSnapshotNodes[1].id,
        name: "GPU 1"
      }),
      createProviderSnapshotNodeGpu({
        snapshotNodeId: providerSnapshotNodes[2].id,
        name: "GPU 1"
      })
    ]);

    await Promise.all([
      providers[0].update({
        lastSuccessfulSnapshotId: providerSnapshots[2].id
      })
    ]);

    await Promise.all([
      createAkashBlock({
        datetime: threeDaysAgo,
        height: 100,
        totalUUsdSpent: 1000
      }),
      createAkashBlock({
        datetime: twoDaysAgo,
        height: 200,
        totalUUsdSpent: 3000
      }),
      createAkashBlock({
        datetime: yesterday,
        height: 300,
        isProcessed: true,
        totalUUsdSpent: 6000
      })
    ]);

    await Promise.all([
      createSinkTotalsSnapshot({
        height: 100,
        mintedAmount: "100",
        mintedCount: 1,
        pendingAmount: "10",
        voidedAmount: "1",
        refundPendingAmount: "2",
        refundedAmount: "3"
      }),
      createSinkTotalsSnapshot({
        height: 200,
        mintedAmount: "300",
        mintedCount: 3,
        pendingAmount: "20",
        voidedAmount: "4",
        refundPendingAmount: "5",
        refundedAmount: "6"
      }),
      createSinkTotalsSnapshot({
        height: 300,
        mintedAmount: "600",
        mintedCount: 6,
        pendingAmount: "30",
        voidedAmount: "7",
        refundPendingAmount: "8",
        refundedAmount: "9"
      })
    ]);

    await Promise.all([createSinkTransfer({ height: 100 }), createSinkTransfer({ height: 200 }), createSinkTransfer({ height: 300 })]);

    const network = container.resolve(CoreConfigService).get("NETWORK");
    const trialCreditSpendDayRepository = container.resolve(TrialCreditSpendDayRepository);
    await Promise.all(
      [threeDaysAgo, twoDaysAgo, yesterday].map(day => trialCreditSpendDayRepository.upsert({ network, date: formatUTCDate(day), uusdSpent: 1 }))
    );

    const frozenWalletDayRepository = container.resolve(FrozenWalletDayRepository);
    await Promise.all(
      [threeDaysAgo, twoDaysAgo, yesterday].map((day, index) =>
        frozenWalletDayRepository.upsert({
          network,
          date: formatUTCDate(day),
          walletCount: 5750 + index,
          ownerFrozenWalletCount: index,
          liquidUakt: 10 + index,
          stakedUakt: 20 + index,
          unbondingUakt: 3000 - index,
          heldUakt: 400 + index
        })
      )
    );
  });

  beforeEach(() => {
    enableFlags([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    nock.cleanAll();
  });

  afterAll(async () => {
    await container.dispose();
  });

  describe("GET /v1/graph-data/{dataName}", () => {
    AuthorizedGraphDataNames.filter(dataName => dataName !== "dailyUUsdSpentNetOfTrialCredits").forEach(dataName => {
      it(`returns graph data for ${dataName}`, async () => {
        const response = await app.request(`/v1/graph-data/${dataName}`);

        const data = (await response.json()) as any;

        expect(response.status).toBe(200);

        expect(data).toEqual({
          currentValue: expect.any(Number),
          compareValue: expect.any(Number),
          snapshots: [
            { date: formatUTCDate(threeDaysAgo) + "T00:00:00.000Z", value: expect.any(Number) },
            { date: formatUTCDate(twoDaysAgo) + "T00:00:00.000Z", value: data.compareValue },
            { date: formatUTCDate(yesterday) + "T00:00:00.000Z", value: data.currentValue }
          ]
        });
      });
    });

    it("returns daily spend net of trial credits per completed day, and over the last 24 hours as the current value", async () => {
      const response = await app.request("/v1/graph-data/dailyUUsdSpentNetOfTrialCredits");

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        currentValue: 3000,
        compareValue: 2000,
        snapshots: [
          { date: formatUTCDate(threeDaysAgo) + "T00:00:00.000Z", value: 999 },
          { date: formatUTCDate(twoDaysAgo) + "T00:00:00.000Z", value: 1999 },
          { date: formatUTCDate(yesterday) + "T00:00:00.000Z", value: 2999 }
        ]
      });
    });

    it("lets shared caches keep graph data for a minute", async () => {
      const response = await app.request("/v1/graph-data/dailyUUsdSpentNetOfTrialCredits");

      expect(response.headers.get("cache-control")).toBe("public, max-age=60, stale-while-revalidate=120");
    });

    it("returns 404 for an invalid data name", async () => {
      const response = await app.request("/v1/graph-data/foo");

      expect(response.status).toBe(404);
    });
  });

  describe("GET /v1/graph-data/gpuUtilization", () => {
    it("keeps reading the chain database while the provider inventory flag is off", async () => {
      const { requests } = interceptProviderInventoryDailyStats({ providerDays: [] });

      const response = await app.request("/v1/graph-data/gpuUtilization");

      expect(response.status).toBe(200);
      expect(((await response.json()) as any).snapshots).toHaveLength(3);
      expect(requests).toEqual([]);
    });

    it("serves the utilization of gpu providers from provider inventory's daily stats while the flag is on", async () => {
      enableFlags([FeatureFlags.PROVIDER_INVENTORY_GRAPH_DATA]);
      const { requests } = interceptProviderInventoryDailyStats({
        providerDays: [
          createProviderDailyStats({ date: formatUTCDate(twoDaysAgo), gpu: { active: 1, pending: 0, available: 2 } }),
          createProviderDailyStats({ date: formatUTCDate(yesterday), gpu: { active: 50, pending: 12.5, available: 37.5 } })
        ]
      });

      const response = await app.request("/v1/graph-data/gpuUtilization");

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        currentValue: 62.5,
        compareValue: 33.33,
        snapshots: [
          { date: formatUTCDate(twoDaysAgo) + "T00:00:00.000Z", value: 33.33 },
          { date: formatUTCDate(yesterday) + "T00:00:00.000Z", value: 62.5 }
        ]
      });
      expect(requests[0]).toEqual({ path: "/v1/provider-daily-stats", query: { from: "2021-03-08", to: expect.any(String), gpuProvidersOnly: "true" } });
    });

    it("falls back to the chain database when provider inventory fails while the flag is on", async () => {
      enableFlags([FeatureFlags.PROVIDER_INVENTORY_GRAPH_DATA]);
      interceptProviderInventoryFailure();

      const response = await app.request("/v1/graph-data/gpuUtilization");

      expect(response.status).toBe(200);
      expect(((await response.json()) as any).snapshots.map((snapshot: { date: string }) => snapshot.date)).toEqual([
        formatUTCDate(threeDaysAgo) + "T00:00:00.000Z",
        formatUTCDate(twoDaysAgo) + "T00:00:00.000Z",
        formatUTCDate(yesterday) + "T00:00:00.000Z"
      ]);
    });
  });

  function enableFlags(flags: FeatureFlagValue[]) {
    vi.spyOn(container.resolve(FeatureFlagsService), "isEnabled").mockImplementation(flag => flags.includes(flag));
  }
});
