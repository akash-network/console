import { serve } from "@hono/node-server";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";
import { container } from "tsyringe";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { GpuNodesResponse } from "@src/http-schemas/gpu-nodes.schema";
import { providerInventory } from "@src/model-schemas/provider-inventory/provider-inventory.schema";
import { DRIZZLE_DB } from "@src/providers/drizzle.provider";
import { gpuNodesRouter } from "@src/routes";
import { HonoErrorHandlerService } from "@src/services/hono-error-handler/hono-error-handler.service";
import type { AppEnv } from "@src/types/app-context";
import type { ClusterState, GpuInfo } from "@src/types/inventory";
import { testDb } from "../setup-functional-tests";

const H100: GpuInfo = { vendor: "nvidia", name: "h100", modelId: "2330", interface: "sxm5", memorySize: "80Gi" };

describe("GET /v1/gpu-nodes", () => {
  let stopServer: () => Promise<void>;

  beforeEach(async () => {
    await testDb.truncate();
  });

  afterEach(async () => {
    await stopServer?.();
  });

  it("lists the gpu nodes of online providers with a fresh stream", async () => {
    const { request, db } = await setup();
    await seedProvider(db, { owner: "akash1gpu", gpu: [8n, 10n] });
    await seedProvider(db, { owner: "akash1nogpu", gpu: [0n, 0n] });
    await seedProvider(db, { owner: "akash1offline", gpu: [8n, 0n], isOnline: false });

    const response = await request("/v1/gpu-nodes");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: [{ owner: "akash1gpu", hostUri: "https://akash1gpu:8443", name: "node-1", gpuAllocatable: 8, gpuAllocated: 10, gpus: [H100] }]
    } satisfies GpuNodesResponse);
  });

  it("lists only providers audited by one of the requested auditors", async () => {
    const { request, db } = await setup();
    await seedProvider(db, { owner: "akash1audited", gpu: [4n, 0n], auditedBy: ["akash1auditor"] });
    await seedProvider(db, { owner: "akash1unaudited", gpu: [4n, 0n] });

    const response = await request("/v1/gpu-nodes?signedBy=akash1other,akash1auditor");

    const body = (await response.json()) as GpuNodesResponse;
    expect(body.data.map(node => node.owner)).toEqual(["akash1audited"]);
  });

  it("rejects a signedBy filter without any address", async () => {
    const { request } = await setup();

    const response = await request("/v1/gpu-nodes?signedBy=");

    expect(response.status).toBe(400);
  });

  it("rejects a signedBy filter carrying a NUL byte", async () => {
    const { request } = await setup();

    const response = await request("/v1/gpu-nodes?signedBy=akash1%00auditor");

    expect(response.status).toBe(400);
  });

  it("also lists the nodes of a provider waiting for its stream to come back within the requested grace period", async () => {
    const { request, db } = await setup();
    await seedProvider(db, { owner: "akash1waiting", gpu: [4n, 0n], isOnlineSince: null });

    const withGrace = (await (await request("/v1/gpu-nodes?graceMinutes=180")).json()) as GpuNodesResponse;
    const withoutGrace = (await (await request("/v1/gpu-nodes")).json()) as GpuNodesResponse;

    expect(withGrace.data.map(node => node.owner)).toEqual(["akash1waiting"]);
    expect(withoutGrace.data).toEqual([]);
  });

  async function setup() {
    const app = new Hono<AppEnv>();
    app.route("/", gpuNodesRouter);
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

async function seedProvider(
  db: PostgresJsDatabase,
  input: { owner: string; gpu: [bigint, bigint]; isOnline?: boolean; isOnlineSince?: Date | null; auditedBy?: string[] }
) {
  const empty = { allocatable: 0n, allocated: 0n };
  const inventory: ClusterState = {
    nodes: [
      {
        name: "node-1",
        cpu: empty,
        memory: empty,
        ephemeralStorage: empty,
        gpu: { quantity: { allocatable: input.gpu[0], allocated: input.gpu[1] }, info: [H100] },
        storageClasses: [],
        cpus: []
      }
    ]
  };
  const isOnline = input.isOnline ?? true;

  await db.insert(providerInventory).values({
    owner: input.owner,
    hostUri: `https://${input.owner}:8443`,
    isOnline,
    isOnlineSince: input.isOnlineSince === undefined && isOnline ? new Date() : input.isOnlineSince ?? null,
    auditedBy: input.auditedBy ?? [],
    inventory
  });
}
