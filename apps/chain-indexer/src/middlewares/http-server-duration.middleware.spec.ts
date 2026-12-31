import type { Histogram, Meter } from "@opentelemetry/api";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { createHttpServerDurationHistogram, HTTP_SERVER_DURATION_METRIC, recordHttpServerDuration } from "@src/middlewares/http-server-duration.middleware";

describe(recordHttpServerDuration.name, () => {
  it("records a request's duration under its route template, method and status class", async () => {
    const { app, histogram } = setup();

    await app.request("/v1/blocks/1234");

    expect(histogram.record).toHaveBeenCalledWith(expect.any(Number), { route: "/v1/blocks/:height", method: "GET", status_class: "2xx" });
  });

  it("records the time from the request's arrival to its response", async () => {
    const { app, histogram } = setup();
    vi.spyOn(performance, "now").mockReturnValueOnce(1_000).mockReturnValueOnce(1_250);

    await app.request("/v1/blocks/1234");

    expect(histogram.record).toHaveBeenCalledWith(250, expect.anything());
  });

  it("labels a client error and a failed request by their status class", async () => {
    const { app, histogram } = setup();

    await app.request("/v1/blocks/1234?invalid=1");
    await app.request("/fail");

    expect(histogram.record).toHaveBeenNthCalledWith(1, expect.any(Number), expect.objectContaining({ route: "/v1/blocks/:height", status_class: "4xx" }));
    expect(histogram.record).toHaveBeenNthCalledWith(2, expect.any(Number), expect.objectContaining({ route: "/fail", status_class: "5xx" }));
  });

  it("labels a path no route serves as unmatched instead of the path itself", async () => {
    const { app, histogram } = setup();

    await app.request("/v1/nothing/here");

    expect(histogram.record).toHaveBeenCalledWith(expect.any(Number), { route: "unmatched", method: "GET", status_class: "4xx" });
  });

  function setup() {
    const histogram = mock<Histogram>();
    const app = new Hono();
    app.use("*", recordHttpServerDuration(histogram));
    app.get("/v1/blocks/:height", c => (c.req.query("invalid") ? c.json({}, 400) : c.json({ height: c.req.param("height") })));
    app.get("/fail", () => {
      throw new Error("boom");
    });
    app.onError((_error, c) => c.text("failed", 500));
    return { app, histogram };
  }
});

describe(createHttpServerDurationHistogram.name, () => {
  it("creates a millisecond histogram with buckets around the statement timeouts", () => {
    const meter = mock<Meter>();

    createHttpServerDurationHistogram(meter);

    expect(meter.createHistogram).toHaveBeenCalledWith(
      HTTP_SERVER_DURATION_METRIC,
      expect.objectContaining({
        description: expect.stringContaining("route template"),
        unit: "ms",
        advice: { explicitBucketBoundaries: expect.arrayContaining([9_000, 29_000, 30_000]) }
      })
    );
    expect(HTTP_SERVER_DURATION_METRIC).toBe("chain_indexer_http_server_duration_ms");
  });
});
