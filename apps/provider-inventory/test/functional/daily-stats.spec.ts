import { serve } from "@hono/node-server";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";
import { container } from "tsyringe";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { providerDailyStats, providerGpuDailyStats } from "@src/model-schemas/provider-daily-stats/provider-daily-stats.schema";
import { DRIZZLE_DB } from "@src/providers/drizzle.provider";
import { dailyStatsRouter } from "@src/routes";
import { HonoErrorHandlerService } from "@src/services/hono-error-handler/hono-error-handler.service";
import type { AppEnv } from "@src/types/app-context";
import { testDb } from "../setup-functional-tests";

describe("daily stats", () => {
  let stopServer: () => Promise<void>;

  beforeEach(async () => {
    await testDb.truncate();
  });

  afterEach(async () => {
    await stopServer?.();
  });

  describe("GET /v1/provider-daily-stats", () => {
    it("returns the network's capacity and usage per day", async () => {
      const { request, db } = await setup();
      await db.insert(providerDailyStats).values([
        {
          date: "2026-03-01",
          owner: "akash1a",
          hostUri: "https://a:8443",
          lastSeenAt: new Date("2026-03-01T23:50:00Z"),
          activeCpu: 1000n,
          availableCpu: 3000n,
          activeGpu: 1n,
          availableGpu: 1n,
          pendingMemory: 64n,
          availablePersistentStorage: 512n,
          nodeCount: 2,
          gpuNodeCount: 1,
          leaseCount: 3,
          deploymentCount: 2
        },
        { date: "2026-03-01", owner: "akash1b", hostUri: "https://b:8443", lastSeenAt: new Date("2026-03-01T23:50:00Z"), availableCpu: 500n, nodeCount: 1 }
      ]);

      const response = await request("/v1/provider-daily-stats?from=2026-03-01&to=2026-03-02");

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        data: [
          {
            date: "2026-03-01",
            providerCount: 2,
            nodeCount: 3,
            gpuNodeCount: 1,
            leaseCount: 3,
            deploymentCount: 2,
            cpu: { active: 1000, pending: 0, available: 3500 },
            gpu: { active: 1, pending: 0, available: 1 },
            memory: { active: 0, pending: 64, available: 0 },
            ephemeralStorage: { active: 0, pending: 0, available: 0 },
            persistentStorage: { active: 0, pending: 0, available: 512 }
          }
        ]
      });
    });

    it("rejects a window longer than 400 days", async () => {
      const { request } = await setup();

      const response = await request("/v1/provider-daily-stats?from=2025-01-01&to=2026-12-31");

      expect(response.status).toBe(400);
    });

    it("rejects a request without a window", async () => {
      const { request } = await setup();

      const response = await request("/v1/provider-daily-stats");

      expect(response.status).toBe(400);
    });
  });

  describe("GET /v1/gpu-daily-stats", () => {
    it("returns each gpu model's supply and usage per day", async () => {
      const { request, db } = await setup();
      await db
        .insert(providerDailyStats)
        .values({ date: "2026-03-01", owner: "akash1a", hostUri: "https://a:8443", lastSeenAt: new Date("2026-03-01T23:50:00Z") });
      await db.insert(providerGpuDailyStats).values([
        { date: "2026-03-01", owner: "akash1a", vendor: "nvidia", model: "h100", nodeCount: 1, totalGpus: 8, leasedGpus: 2 },
        { date: "2026-03-01", owner: "akash1a", vendor: "nvidia", model: "t4", nodeCount: 1, totalGpus: 1, leasedGpus: 0 }
      ]);

      const response = await request("/v1/gpu-daily-stats?from=2026-03-01&to=2026-03-01&vendor=NVIDIA&model=h100");

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        data: [{ date: "2026-03-01", vendor: "nvidia", model: "h100", providerCount: 1, nodeCount: 1, totalGpus: 8, leasedGpus: 2, utilization: 25 }]
      });
    });

    it("rejects a window that ends before it starts", async () => {
      const { request } = await setup();

      const response = await request("/v1/gpu-daily-stats?from=2026-03-02&to=2026-03-01");

      expect(response.status).toBe(400);
    });
  });

  async function setup() {
    const app = new Hono<AppEnv>();
    app.route("/", dailyStatsRouter);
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
