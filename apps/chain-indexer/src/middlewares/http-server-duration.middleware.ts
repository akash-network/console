import type { Histogram, Meter } from "@opentelemetry/api";
import type { Context, MiddlewareHandler } from "hono";
import { routePath } from "hono/route";

export const HTTP_SERVER_DURATION_METRIC = "chain_indexer_http_server_duration_ms";

/** Spans the api role's 9 s statement timeout and the slow routes' 29 s one, so a p95 near either bound lands in its own bucket. */
const DURATION_BUCKETS_MS = [5, 10, 25, 50, 100, 250, 500, 1_000, 2_500, 5_000, 7_500, 9_000, 10_000, 20_000, 29_000, 30_000];

const UNMATCHED_ROUTE = "unmatched";

/** The path Hono reports for a request only the app-wide middleware matched. */
const CATCH_ALL_ROUTE = "/*";

export function createHttpServerDurationHistogram(meter: Meter): Histogram {
  return meter.createHistogram(HTTP_SERVER_DURATION_METRIC, {
    description: "Time the api role took to answer a request, by route template and status class",
    unit: "ms",
    advice: { explicitBucketBoundaries: DURATION_BUCKETS_MS }
  });
}

/** Labels the route template rather than the raw path, so an address or height never becomes a series of its own. */
export function recordHttpServerDuration(histogram: Histogram): MiddlewareHandler {
  return async (c, next) => {
    const startedAt = performance.now();
    await next();
    histogram.record(performance.now() - startedAt, { route: routeTemplate(c), method: c.req.method, status_class: statusClass(c.res.status) });
  };
}

function routeTemplate(c: Context): string {
  const path = routePath(c, -1);
  return path === CATCH_ALL_ROUTE ? UNMATCHED_ROUTE : path;
}

function statusClass(status: number): string {
  return `${Math.floor(status / 100)}xx`;
}
