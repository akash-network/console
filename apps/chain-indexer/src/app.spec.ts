import type { Histogram, Meter } from "@opentelemetry/api";
import { metrics } from "@opentelemetry/api";
import type postgres from "postgres";
import { container } from "tsyringe";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import { envSchema } from "@src/config/env.config";
import { cancelOnRequestAbort } from "@src/db/request-query-cancellation";
import { HTTP_SERVER_DURATION_METRIC } from "@src/middlewares/http-server-duration.middleware";
import { APP_CONFIG } from "@src/providers/app-config.provider";
import { BlockQueryService } from "@src/services/block-query/block-query.service";

describe(createApp.name, () => {
  it("serves the query routes and the OpenAPI document on the api role", async () => {
    const { app } = setup({ role: "api" });

    expect((await app.request("/v1/blocks?limit=1")).status).toBe(200);
    expect((await app.request("/v1/doc")).status).toBe(200);
  });

  it("does not mount the query routes or the OpenAPI document on a writer role", async () => {
    const { app } = setup({ role: "sync" });

    expect((await app.request("/v1/blocks?limit=1")).status).toBe(404);
    expect((await app.request("/v1/doc")).status).toBe(404);
  });

  it("records the duration of each api request under its route template", async () => {
    const { app, meter, histogram } = setup({ role: "api" });

    await app.request("/v1/blocks?limit=1");

    expect(metrics.getMeter).toHaveBeenCalledWith("chain-indexer-api");
    expect(meter.createHistogram).toHaveBeenCalledWith(HTTP_SERVER_DURATION_METRIC, expect.anything());
    expect(histogram.record).toHaveBeenCalledWith(expect.any(Number), { route: "/v1/blocks", method: "GET", status_class: "2xx" });
  });

  it("binds the queries an api request sends to the request's signal", async () => {
    const { app, blockQuery } = setup({ role: "api" });
    const query = mock<postgres.PendingQuery<postgres.Row[]>>();
    query.signal.mockReturnValue(query);
    const client = cancelOnRequestAbort(mock<postgres.Sql>({ unsafe: vi.fn(() => query) }));
    blockQuery.listLatest.mockImplementation(async () => {
      client.unsafe("SELECT 1");
      return [];
    });

    await app.request("/v1/blocks?limit=1");

    expect(query.signal).toHaveBeenCalledWith(expect.any(AbortSignal));
  });

  it("records no request duration on a writer role", async () => {
    const { app, histogram } = setup({ role: "sync" });

    await app.request("/v1/blocks?limit=1");

    expect(histogram.record).not.toHaveBeenCalled();
  });

  function setup(input: { role: "api" | "sync" }) {
    const histogram = mock<Histogram>();
    const meter = mock<Meter>({ createHistogram: vi.fn(() => histogram) });
    vi.spyOn(metrics, "getMeter").mockReturnValue(meter);
    const blockQuery = mock<BlockQueryService>();
    blockQuery.listLatest.mockResolvedValue([]);
    container.registerInstance(BlockQueryService, blockQuery);
    container.registerInstance(APP_CONFIG, envSchema.parse({ POSTGRES_DB_URI: "postgres://unit:unit@localhost:5432/unit", INDEXER_ROLE: input.role }));
    return { app: createApp(input.role), meter, histogram, blockQuery };
  }
});
