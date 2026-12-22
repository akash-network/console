import type { Provider, ProviderSnapshot } from "@akashnetwork/database/dbSchemas/akash";
import { subHours } from "date-fns";
import nock from "nock";
import { container } from "tsyringe";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { FeatureFlags, type FeatureFlagValue } from "@src/core/services/feature-flags/feature-flags";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { DASHBOARD_CONFIG } from "@src/dashboard/providers/config.provider";
import { app, initDb } from "@src/rest-app";

import { createAkashBlock, createDay, createProvider, createProviderSnapshot } from "@test/seeders";
import { createInventoryNetworkCapacity } from "@test/seeders/provider-inventory-capacity.seeder";
import { interceptProviderInventoryCapacity, interceptProviderInventoryCapacityFailure } from "@test/services/provider-inventory-capacity-intercept";
import { formatUTCDate } from "@test/utils";

describe("Network Capacity", () => {
  let providers: Provider[];
  let providerSnapshots: ProviderSnapshot[];
  const now = new Date();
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

    await Promise.all([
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

  afterAll(async () => {
    await container.dispose();
  });

  describe("GET /v1/network-capacity", () => {
    const chainCapacity = {
      activeProviderCount: 2,
      resources: {
        cpu: { active: 902, pending: 912, available: 922, total: 2736 },
        gpu: { active: 904, pending: 914, available: 924, total: 2742 },
        memory: { active: 906, pending: 916, available: 926, total: 2748 },
        storage: {
          ephemeral: { active: 910, pending: 920, available: 930, total: 2760 },
          persistent: { active: 908, pending: 918, available: 928, total: 2754 },
          total: { active: 1818, pending: 1838, available: 1858, total: 5514 }
        }
      }
    };

    beforeEach(() => {
      enableFlags([]);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      nock.cleanAll();
    });

    it("returns network capacity stats", async () => {
      const response = await app.request("/v1/network-capacity");

      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data).toEqual(chainCapacity);
    });

    it("keeps reading the chain database while the provider inventory flag is off", async () => {
      const { requests } = interceptProviderInventoryCapacity({ networkCapacity: createInventoryNetworkCapacity() });

      const response = await app.request("/v1/network-capacity");

      expect(await response.json()).toEqual(chainCapacity);
      expect(requests).toEqual([]);
    });

    it("serves provider inventory's network capacity in the legacy shape while the flag is on", async () => {
      enableFlags([FeatureFlags.PROVIDER_INVENTORY_NETWORK_CAPACITY]);
      const networkCapacity = createInventoryNetworkCapacity({ activeProviderCount: 80, nodeCount: 450 });
      const { requests } = interceptProviderInventoryCapacity({ networkCapacity });

      const response = await app.request("/v1/network-capacity");

      expect(response.status).toBe(200);
      expect(await response.text()).toBe(JSON.stringify({ resources: networkCapacity.resources, activeProviderCount: 80 }));
      expect(requests).toEqual([
        { path: "/v1/network-capacity", query: { graceMinutes: String(container.resolve(DASHBOARD_CONFIG).PROVIDER_UPTIME_GRACE_PERIOD_MINUTES) } }
      ]);
    });

    it("falls back to the chain database when provider inventory fails while the flag is on", async () => {
      enableFlags([FeatureFlags.PROVIDER_INVENTORY_NETWORK_CAPACITY]);
      interceptProviderInventoryCapacityFailure();

      const response = await app.request("/v1/network-capacity");

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(chainCapacity);
    });
  });

  function enableFlags(flags: FeatureFlagValue[]) {
    vi.spyOn(container.resolve(FeatureFlagsService), "isEnabled").mockImplementation(flag => flags.includes(flag));
  }
});
