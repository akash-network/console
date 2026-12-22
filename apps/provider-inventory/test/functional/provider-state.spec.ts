import { serve } from "@hono/node-server";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";
import { container } from "tsyringe";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ProviderState, ProviderStatesResponse } from "@src/http-schemas/provider-state.schema";
import { providerIncidents } from "@src/model-schemas/provider-incident/provider-incident.schema";
import { providerInventory } from "@src/model-schemas/provider-inventory/provider-inventory.schema";
import { DRIZZLE_DB } from "@src/providers/drizzle.provider";
import { providerRouter, providerStateRouter } from "@src/routes";
import { HonoErrorHandlerService } from "@src/services/hono-error-handler/hono-error-handler.service";
import type { AppEnv } from "@src/types/app-context";
import type { ClusterState } from "@src/types/inventory";
import { testDb } from "../setup-functional-tests";

describe("provider state", () => {
  let stopServer: () => Promise<void>;

  beforeEach(async () => {
    await testDb.truncate();
  });

  afterEach(async () => {
    await stopServer?.();
  });

  describe("GET /v1/providers", () => {
    it("answers the current state of every tracked provider", async () => {
      const { request, db } = await setup();
      await db.insert(providerInventory).values({
        owner: "akash1online",
        hostUri: "https://online:8443",
        isOnline: true,
        isOnlineSince: new Date("2026-12-01T00:00:00.000Z"),
        inventory: CLUSTER,
        akashVersion: "0.6.4",
        cosmosSdkVersion: "0.45.16",
        ip: "203.0.113.10",
        ipRegion: "Ontario",
        ipRegionCode: "ON",
        ipCountry: "Canada",
        ipCountryCode: "CA",
        ipLat: "43.6532",
        ipLon: "-79.3832"
      });
      await db.insert(providerInventory).values({ owner: "akash1offline", hostUri: "https://offline:8443", inventory: { leaseCount: 0 } });
      await db.insert(providerIncidents).values({ provider: "akash1offline", startedAt: new Date("2026-12-10T00:00:00.000Z") });

      const response = await request("/v1/providers");

      expect(response.status).toBe(200);
      const body = (await response.json()) as ProviderStatesResponse;
      expect(body.data.map(provider => provider.owner)).toEqual(["akash1offline", "akash1online"]);
      expect(body.data[0]).toMatchObject({ isOnline: false, isOnlineSince: null, lastSeenAt: "2026-12-10T00:00:00.000Z", nodes: [] });
      expect(body.data[1]).toEqual({
        owner: "akash1online",
        hostUri: "https://online:8443",
        isOnline: true,
        isOnlineSince: "2026-12-01T00:00:00.000Z",
        lastSeenAt: expect.any(String),
        akashVersion: "0.6.4",
        cosmosSdkVersion: "0.45.16",
        ip: "203.0.113.10",
        ipRegion: "Ontario",
        ipRegionCode: "ON",
        ipCountry: "Canada",
        ipCountryCode: "CA",
        ipLat: 43.6532,
        ipLon: -79.3832,
        leaseCount: 3,
        deploymentCount: 2,
        stats: {
          cpu: { active: 2000, pending: 500, available: 6000 },
          gpu: { active: 1, pending: 0, available: 3 },
          memory: { active: 1024, pending: 0, available: 3072 },
          ephemeralStorage: { active: 100, pending: 0, available: 900 },
          persistentStorage: { active: 50, pending: 0, available: 600 }
        },
        nodes: [
          {
            name: "node-1",
            cpuAllocatable: 8000,
            cpuAllocated: 2000,
            memoryAllocatable: 4096,
            memoryAllocated: 1024,
            ephemeralStorageAllocatable: 1000,
            ephemeralStorageAllocated: 100,
            gpuAllocatable: 4,
            gpuAllocated: 1,
            storageClasses: ["beta2"],
            capabilitiesStorageHDD: false,
            capabilitiesStorageSSD: true,
            capabilitiesStorageNVME: false,
            gpus: [{ vendor: "nvidia", name: "h100", modelId: "2330", interface: "sxm5", memorySize: "80Gi" }],
            cpus: [{ vendor: "GenuineIntel", model: "Intel(R) Xeon(R) Platinum 8480+", vcores: 112, arch: "amd64" }]
          }
        ]
      } satisfies ProviderState);
    });

    it("answers only the providers whose owners are listed", async () => {
      const { request, db } = await setup();
      await db.insert(providerInventory).values([
        { owner: "akash1a", hostUri: "https://a:8443" },
        { owner: "akash1b", hostUri: "https://b:8443" },
        { owner: "akash1c", hostUri: "https://c:8443" }
      ]);

      const response = await request("/v1/providers?owners=akash1a,akash1c");

      expect(response.status).toBe(200);
      const body = (await response.json()) as ProviderStatesResponse;
      expect(body.data.map(provider => provider.owner)).toEqual(["akash1a", "akash1c"]);
    });

    it("rejects an owners filter without any address", async () => {
      const { request } = await setup();

      const response = await request("/v1/providers?owners=,");

      expect(response.status).toBe(400);
    });

    it("rejects an owners filter carrying a NUL byte", async () => {
      const { request } = await setup();

      const response = await request("/v1/providers?owners=akash1%00a");

      expect(response.status).toBe(400);
    });

    it("keeps answering the list when one provider reports quantities beyond what JSON numbers carry", async () => {
      const { request, db } = await setup();
      const huge = 10n ** 40n;
      await db.insert(providerInventory).values([
        { owner: "akash1huge", hostUri: "https://huge:8443", isOnline: true, isOnlineSince: new Date(), inventory: clusterWithCpu(huge) },
        { owner: "akash1normal", hostUri: "https://normal:8443", isOnline: true, isOnlineSince: new Date(), inventory: clusterWithCpu(4000n) }
      ]);

      const response = await request("/v1/providers");

      expect(response.status).toBe(200);
      const body = (await response.json()) as ProviderStatesResponse;
      expect(body.data.map(provider => provider.stats.cpu.available)).toEqual([Number.MAX_SAFE_INTEGER, 4000]);
    });
  });

  describe("GET /v1/providers/{owner}/inventory", () => {
    it("answers the current state of the provider", async () => {
      const { request, db } = await setup();
      await db
        .insert(providerInventory)
        .values({ owner: "akash1known", hostUri: "https://known:8443", isOnline: true, isOnlineSince: new Date(), inventory: CLUSTER });

      const response = await request("/v1/providers/akash1known/inventory");

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ owner: "akash1known", isOnline: true, leaseCount: 3, stats: { cpu: { available: 6000 } } });
    });

    it("answers 404 for a provider the inventory does not know", async () => {
      const { request, db } = await setup();
      await db.insert(providerInventory).values({ owner: "akash1known", hostUri: "https://known:8443" });

      const response = await request("/v1/providers/akash1unknown/inventory");

      expect(response.status).toBe(404);
    });

    it("answers 400 for an owner carrying a NUL byte", async () => {
      const { request } = await setup();

      const response = await request("/v1/providers/akash1%00unknown/inventory");

      expect(response.status).toBe(400);
    });

    it("leaves the existing provider record route answering as before", async () => {
      const { request, db } = await setup();
      await db.insert(providerInventory).values({ owner: "akash1known", hostUri: "https://known:8443", isOnline: true, reclamationWindow: 3600 });

      const response = await request("/v1/providers/akash1known");

      expect(await response.json()).toEqual({ owner: "akash1known", hostUri: "https://known:8443", isOnline: true, reclamationWindow: 3600 });
    });
  });

  async function setup() {
    const app = new Hono<AppEnv>();
    app.route("/", providerRouter);
    app.route("/", providerStateRouter);
    app.onError(container.resolve(HonoErrorHandlerService).handle);

    const server = serve({ fetch: app.fetch, port: 0 });
    await new Promise<void>(resolve => server.once("listening", resolve));
    const { port } = server.address() as AddressInfo;
    stopServer = () => new Promise<void>(resolve => server.close(() => resolve()));

    return {
      db: container.resolve<PostgresJsDatabase>(DRIZZLE_DB),
      request: (path: string) => fetch(`http://127.0.0.1:${port}${path}`)
    };
  }
});

const CLUSTER: ClusterState = {
  nodes: [
    {
      name: "node-1",
      cpu: { allocatable: 8000n, allocated: 2000n },
      memory: { allocatable: 4096n, allocated: 1024n },
      ephemeralStorage: { allocatable: 1000n, allocated: 100n },
      gpu: { quantity: { allocatable: 4n, allocated: 1n }, info: [{ vendor: "nvidia", name: "h100", modelId: "2330", interface: "sxm5", memorySize: "80Gi" }] },
      storageClasses: ["beta2"],
      cpus: [{ vendor: "GenuineIntel", model: "Intel(R) Xeon(R) Platinum 8480+", arch: "amd64", vcores: 112 }]
    }
  ],
  storage: { beta2: { class: "beta2", quantity: { allocatable: 1000n, allocated: 400n } } },
  leaseCount: 3,
  deploymentCount: 2,
  reservations: {
    active: { cpuMillicores: 2000n, memory: 1024n, gpu: 1n, ephemeralStorage: 100n, persistentStorage: 50n },
    pending: { cpuMillicores: 500n, memory: 0n, gpu: 0n, ephemeralStorage: 0n, persistentStorage: 0n }
  }
};

function clusterWithCpu(allocatable: bigint): ClusterState {
  const [node] = CLUSTER.nodes!;
  return { nodes: [{ ...node, cpu: { allocatable, allocated: 0n } }] };
}
