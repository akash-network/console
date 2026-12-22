import { serve } from "@hono/node-server";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";
import { container } from "tsyringe";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { providerIncidents } from "@src/model-schemas/provider-incident/provider-incident.schema";
import { providerInventory } from "@src/model-schemas/provider-inventory/provider-inventory.schema";
import { DRIZZLE_DB } from "@src/providers/drizzle.provider";
import { providerUptimeRouter } from "@src/routes";
import { HonoErrorHandlerService } from "@src/services/hono-error-handler/hono-error-handler.service";
import type { AppEnv } from "@src/types/app-context";
import { testDb } from "../setup-functional-tests";

const HOUR_IN_MS = 60 * 60 * 1000;
const DAY_IN_MS = 24 * HOUR_IN_MS;
const STEP_IN_MS = 15 * 60 * 1000;

describe("provider uptime routes", () => {
  let stopServer: () => Promise<void>;

  beforeEach(async () => {
    await testDb.truncate();
  });

  afterEach(async () => {
    await stopServer?.();
  });

  describe("GET /v1/provider-uptime", () => {
    it("returns the uptime of every tracked provider over 24 hours, 7 days and 30 days", async () => {
      const { request, db } = await setup();
      await seedProvider(db, { owner: "akash1steady", trackedSince: ago(60 * DAY_IN_MS) });
      await seedProvider(db, { owner: "akash1flaky", trackedSince: ago(60 * DAY_IN_MS) });
      await seedIncident(db, { provider: "akash1flaky", startedAt: ago(3 * DAY_IN_MS), endedAt: ago(3 * DAY_IN_MS - 12 * HOUR_IN_MS) });

      const response = await request("/v1/provider-uptime");

      expect(response.status).toBe(200);
      const body = (await response.json()) as { providers: { owner: string; uptime1d: number; uptime7d: number; uptime30d: number }[] };
      expect(body.providers.map(provider => provider.owner)).toEqual(["akash1flaky", "akash1steady"]);
      expect(body.providers[1]).toEqual({ owner: "akash1steady", uptime1d: 1, uptime7d: 1, uptime30d: 1 });
      expect(body.providers[0].uptime1d).toBe(1);
      expect(body.providers[0].uptime7d).toBeCloseTo(1 - 0.5 / 7, 4);
      expect(body.providers[0].uptime30d).toBeCloseTo(1 - 0.5 / 30, 4);
    });

    it("returns an empty list when the inventory tracks no provider", async () => {
      const { request } = await setup();

      const response = await request("/v1/provider-uptime");

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ providers: [] });
    });
  });

  describe("GET /v1/providers/{owner}/uptime", () => {
    it("returns the provider's uptime with a 15-minute timeline over the last 24 hours", async () => {
      const { request, db } = await setup();
      await seedProvider(db, { owner: "akash1dark", trackedSince: ago(60 * DAY_IN_MS) });
      await seedIncident(db, { provider: "akash1dark", startedAt: ago(24 * STEP_IN_MS - STEP_IN_MS / 2), endedAt: null });

      const response = await request("/v1/providers/akash1dark/uptime");

      expect(response.status).toBe(200);
      const body = (await response.json()) as { owner: string; uptime1d: number; timeline: { checkDate: string; isOnline: boolean }[] };
      expect(body.owner).toBe("akash1dark");
      expect(body.uptime1d).toBeCloseTo(1 - 23.5 / 96, 4);
      expect(body.timeline).toHaveLength(96);
      expect(body.timeline.filter(point => !point.isOnline)).toHaveLength(24);
      expect(body.timeline.at(-1)?.isOnline).toBe(false);
      expect(new Date(body.timeline[1].checkDate).getTime() - new Date(body.timeline[0].checkDate).getTime()).toBe(STEP_IN_MS);
    });

    it("answers 404 for a provider the inventory does not track", async () => {
      const { request, db } = await setup();
      await seedProvider(db, { owner: "akash1known", trackedSince: ago(DAY_IN_MS) });

      const response = await request("/v1/providers/akash1unknown/uptime");

      expect(response.status).toBe(404);
    });

    it("answers 400 for an owner carrying a NUL byte", async () => {
      const { request } = await setup();

      const response = await request("/v1/providers/akash1%00unknown/uptime");

      expect(response.status).toBe(400);
    });
  });

  async function setup() {
    const app = new Hono<AppEnv>();
    app.route("/", providerUptimeRouter);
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

function ago(ms: number): Date {
  return new Date(Date.now() - ms);
}

async function seedProvider(db: PostgresJsDatabase, input: { owner: string; trackedSince: Date }): Promise<void> {
  await db.insert(providerInventory).values({ owner: input.owner, hostUri: `https://${input.owner}:8443`, createdAt: input.trackedSince });
}

async function seedIncident(db: PostgresJsDatabase, input: { provider: string; startedAt: Date; endedAt: Date | null }): Promise<void> {
  await db.insert(providerIncidents).values({ provider: input.provider, startedAt: input.startedAt, lastAttemptAt: input.startedAt, endedAt: input.endedAt });
}
