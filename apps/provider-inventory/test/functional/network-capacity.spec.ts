import { serve } from "@hono/node-server";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";
import { container } from "tsyringe";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { NetworkCapacityResponse } from "@src/http-schemas/network-capacity.schema";
import { providerInventory } from "@src/model-schemas/provider-inventory/provider-inventory.schema";
import { DRIZZLE_DB } from "@src/providers/drizzle.provider";
import { networkCapacityRouter } from "@src/routes";
import { HonoErrorHandlerService } from "@src/services/hono-error-handler/hono-error-handler.service";
import type { AppEnv } from "@src/types/app-context";
import type { ClusterState } from "@src/types/inventory";
import { testDb } from "../setup-functional-tests";

describe("GET /v1/network-capacity", () => {
  let stopServer: () => Promise<void>;

  beforeEach(async () => {
    await testDb.truncate();
  });

  afterEach(async () => {
    await stopServer?.();
  });

  it("sums the resources of online providers with a fresh stream, counting each host once", async () => {
    const { request, db } = await setup();
    await db.insert(providerInventory).values([
      { owner: "akash1a", hostUri: "https://a:8443", isOnline: true, isOnlineSince: new Date(), inventory: cluster({ cpu: 4000n, activeCpu: 1000n }) },
      {
        owner: "akash1shared",
        hostUri: "https://a:8443",
        isOnline: true,
        isOnlineSince: new Date(),
        createdAt: new Date("2020-01-01T00:00:00.000Z"),
        inventory: cluster({ cpu: 4000n, activeCpu: 1000n })
      },
      { owner: "akash1b", hostUri: "https://b:8443", isOnline: true, isOnlineSince: new Date(), inventory: cluster({ cpu: 2000n, activeCpu: 500n }) },
      { owner: "akash1stale", hostUri: "https://stale:8443", isOnline: true, isOnlineSince: null, inventory: cluster({ cpu: 9000n, activeCpu: 0n }) },
      { owner: "akash1offline", hostUri: "https://offline:8443", isOnline: false, inventory: cluster({ cpu: 9000n, activeCpu: 0n }) }
    ]);

    const response = await request("/v1/network-capacity");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      activeProviderCount: 2,
      nodeCount: 2,
      resources: {
        cpu: { active: 1500, pending: 0, available: 6000, total: 7500 },
        gpu: { active: 0, pending: 0, available: 0, total: 0 },
        memory: { active: 0, pending: 0, available: 0, total: 0 },
        storage: {
          ephemeral: { active: 0, pending: 0, available: 0, total: 0 },
          persistent: { active: 0, pending: 0, available: 0, total: 0 },
          total: { active: 0, pending: 0, available: 0, total: 0 }
        }
      }
    } satisfies NetworkCapacityResponse);
  });

  async function setup() {
    const app = new Hono<AppEnv>();
    app.route("/", networkCapacityRouter);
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

function cluster(input: { cpu: bigint; activeCpu: bigint }): ClusterState {
  const none = { cpuMillicores: 0n, memory: 0n, gpu: 0n, ephemeralStorage: 0n, persistentStorage: 0n };
  const empty = { allocatable: 0n, allocated: 0n };

  return {
    nodes: [
      {
        name: "node-1",
        cpu: { allocatable: input.cpu, allocated: 0n },
        memory: empty,
        ephemeralStorage: empty,
        gpu: { quantity: empty, info: [] },
        storageClasses: [],
        cpus: []
      }
    ],
    reservations: { active: { ...none, cpuMillicores: input.activeCpu }, pending: none }
  };
}
