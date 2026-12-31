import type { Provider, ProviderSnapshot, ProviderSnapshotNode } from "@akashnetwork/database/dbSchemas/akash";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { fromLegacySnapshot, fromProviderInventory } from "./provider-status";

import { createProviderState, createProviderUptime } from "@test/seeders/provider-state.seeder";

describe("provider status", () => {
  describe(fromProviderInventory.name, () => {
    it("reads liveness, versions, location, counts, stats and nodes from the provider's inventory state", () => {
      const node = { gpus: [{ vendor: "nvidia", name: "h100", interface: "sxm5", memorySize: "80Gi" }], cpus: [] };
      const state = createProviderState({
        isOnline: true,
        lastSeenAt: "2026-12-20T10:00:00.000Z",
        akashVersion: "0.6.4",
        cosmosSdkVersion: "0.45.16",
        ipRegion: "Ontario",
        ipRegionCode: "ON",
        ipCountry: "Canada",
        ipCountryCode: "CA",
        ipLat: 43.6532,
        ipLon: -79.3832,
        leaseCount: 12,
        deploymentCount: 9,
        nodes: [node]
      });
      const uptime = createProviderUptime({ owner: state.owner, uptime1d: 1, uptime7d: 0.99, uptime30d: 0.95 });

      expect(fromProviderInventory(state, uptime)).toEqual({
        isOnline: true,
        lastCheckDate: new Date("2026-12-20T10:00:00.000Z"),
        lastOnlineDate: new Date("2026-12-20T10:00:00.000Z"),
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
        resources: state.stats,
        nodes: [node]
      });
    });

    it("keeps a coordinate of zero instead of dropping it", () => {
      const status = fromProviderInventory(createProviderState({ ipLat: 0, ipLon: 0 }), undefined);

      expect(status.ipLat).toBe("0");
      expect(status.ipLon).toBe("0");
    });

    it("leaves dates, location and counts unknown when the inventory has none", () => {
      const status = fromProviderInventory(
        createProviderState({ isOnline: false, lastSeenAt: null, ipLat: null, ipLon: null, leaseCount: null, deploymentCount: null }),
        undefined
      );

      expect(status).toMatchObject({
        isOnline: false,
        lastCheckDate: null,
        lastOnlineDate: null,
        ipLat: null,
        ipLon: null,
        leaseCount: null,
        deploymentCount: null,
        uptime1d: null,
        uptime7d: null,
        uptime30d: null
      });
    });

    it("reads a provider the inventory does not track as offline with nothing known about it", () => {
      expect(fromProviderInventory(undefined, undefined)).toEqual({
        isOnline: false,
        lastCheckDate: null,
        lastOnlineDate: null,
        cosmosSdkVersion: null,
        akashVersion: null,
        ipRegion: null,
        ipRegionCode: null,
        ipCountry: null,
        ipCountryCode: null,
        ipLat: null,
        ipLon: null,
        uptime1d: null,
        uptime7d: null,
        uptime30d: null,
        leaseCount: undefined,
        deploymentCount: undefined,
        resources: null,
        nodes: []
      });
    });
  });

  describe(fromLegacySnapshot.name, () => {
    it("reads the provider's off-chain columns and its last successful snapshot", () => {
      const checkDate = new Date("2026-12-20T09:45:00.000Z");
      const lastCheckDate = new Date("2026-12-20T09:50:00.000Z");
      const nodes = [mock<ProviderSnapshotNode>({ gpus: [], cpus: [] })];
      const provider = mock<Provider>({
        isOnline: true,
        cosmosSdkVersion: "0.45.16",
        akashVersion: "0.6.4",
        ipRegion: "Quebec",
        ipRegionCode: "QC",
        ipCountry: "Canada",
        ipCountryCode: "CA",
        ipLat: "45.5",
        ipLon: "-73.6",
        uptime1d: 1,
        uptime7d: 0.9,
        uptime30d: 0.8
      });
      const snapshot = mock<ProviderSnapshot>({
        leaseCount: 3,
        deploymentCount: 2,
        activeCPU: 1,
        pendingCPU: 2,
        availableCPU: 3,
        activeGPU: 4,
        pendingGPU: 5,
        availableGPU: 6,
        activeMemory: 7,
        pendingMemory: 8,
        availableMemory: 9,
        activeEphemeralStorage: 10,
        pendingEphemeralStorage: 11,
        availableEphemeralStorage: 12,
        activePersistentStorage: 13,
        pendingPersistentStorage: 14,
        availablePersistentStorage: 15,
        nodes
      });
      provider.lastCheckDate = lastCheckDate;
      snapshot.checkDate = checkDate;

      expect(fromLegacySnapshot(provider, snapshot)).toEqual({
        isOnline: true,
        lastCheckDate,
        lastOnlineDate: checkDate,
        cosmosSdkVersion: "0.45.16",
        akashVersion: "0.6.4",
        ipRegion: "Quebec",
        ipRegionCode: "QC",
        ipCountry: "Canada",
        ipCountryCode: "CA",
        ipLat: "45.5",
        ipLon: "-73.6",
        uptime1d: 1,
        uptime7d: 0.9,
        uptime30d: 0.8,
        leaseCount: 3,
        deploymentCount: 2,
        resources: {
          cpu: { active: 1, pending: 2, available: 3 },
          gpu: { active: 4, pending: 5, available: 6 },
          memory: { active: 7, pending: 8, available: 9 },
          ephemeralStorage: { active: 10, pending: 11, available: 12 },
          persistentStorage: { active: 13, pending: 14, available: 15 }
        },
        nodes
      });
    });

    it("counts a snapshot quantity the indexer left empty as nothing", () => {
      const snapshot = mock<ProviderSnapshot>({
        activeCPU: undefined,
        pendingCPU: undefined,
        availableCPU: undefined,
        activeGPU: undefined,
        pendingGPU: undefined,
        availableGPU: undefined,
        activeMemory: undefined,
        pendingMemory: undefined,
        availableMemory: undefined,
        activeEphemeralStorage: undefined,
        pendingEphemeralStorage: undefined,
        availableEphemeralStorage: undefined,
        activePersistentStorage: undefined,
        pendingPersistentStorage: undefined,
        availablePersistentStorage: undefined,
        nodes: undefined
      });

      const status = fromLegacySnapshot(mock<Provider>({ isOnline: true }), snapshot);

      const nothing = { active: 0, pending: 0, available: 0 };
      expect(status.resources).toEqual({ cpu: nothing, gpu: nothing, memory: nothing, ephemeralStorage: nothing, persistentStorage: nothing });
      expect(status.nodes).toEqual([]);
    });

    it("reads a provider without a successful snapshot as having no capacity, counts or nodes", () => {
      const provider = mock<Provider>({
        isOnline: undefined,
        lastCheckDate: undefined,
        cosmosSdkVersion: undefined,
        akashVersion: undefined,
        ipRegion: undefined,
        ipRegionCode: undefined,
        ipCountry: undefined,
        ipCountryCode: undefined,
        ipLat: undefined,
        ipLon: undefined,
        uptime1d: undefined,
        uptime7d: undefined,
        uptime30d: undefined
      });

      expect(fromLegacySnapshot(provider, null)).toEqual({
        isOnline: false,
        lastCheckDate: null,
        lastOnlineDate: null,
        cosmosSdkVersion: null,
        akashVersion: null,
        ipRegion: null,
        ipRegionCode: null,
        ipCountry: null,
        ipCountryCode: null,
        ipLat: null,
        ipLon: null,
        uptime1d: null,
        uptime7d: null,
        uptime30d: null,
        leaseCount: undefined,
        deploymentCount: undefined,
        resources: null,
        nodes: []
      });
    });
  });
});
