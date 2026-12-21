import { Hono } from "hono";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { AuthService } from "@src/auth/services/auth.service";
import type { CacheControlOptions } from "./cacheControlMiddleware";
import { cacheControlMiddleware, IMMUTABLE_CACHE, NO_STORE_CACHE, setCacheControl } from "./cacheControlMiddleware";

describe("cacheControlMiddleware", () => {
  it("serves the route's lifetime publicly to anonymous callers", async () => {
    const { request } = setup({ routeCache: { maxAge: 15, staleWhileRevalidate: 30 } });

    const response = await request();

    expect(response.headers.get("Cache-Control")).toBe("public, max-age=15, stale-while-revalidate=30");
  });

  it("keeps a signed-in caller's response out of shared caches", async () => {
    const { request } = setup({ routeCache: { maxAge: 15 }, userId: "user-1" });

    const response = await request();

    expect(response.headers.get("Cache-Control")).toBe("private, max-age=15");
  });

  it("stores nothing for a route without a lifetime", async () => {
    const { request } = setup({});

    const response = await request();

    expect(response.headers.get("Cache-Control")).toBe("public, no-store");
  });

  it("keeps the policy the handler picked for the response over the route's", async () => {
    const { request } = setup({ routeCache: { maxAge: 15 }, handlerCache: IMMUTABLE_CACHE });

    const response = await request();

    expect(response.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
  });

  it("marks a handler's immutable response private for a signed-in caller", async () => {
    const { request } = setup({ handlerCache: IMMUTABLE_CACHE, userId: "user-1" });

    const response = await request();

    expect(response.headers.get("Cache-Control")).toBe("private, max-age=31536000, immutable");
  });

  it("leaves a response that is not a 200 without a header unless the handler sets one", async () => {
    const { request } = setup({ routeCache: { maxAge: 15 }, status: 404 });

    const response = await request();

    expect(response.headers.get("Cache-Control")).toBeNull();
  });

  it("keeps a handler's no-store on a not found response", async () => {
    const { request } = setup({ routeCache: { maxAge: 15 }, status: 404, handlerCache: NO_STORE_CACHE });

    const response = await request();

    expect(response.headers.get("Cache-Control")).toBe("public, no-store");
  });

  it("leaves requests other than GET alone", async () => {
    const { request } = setup({ routeCache: { maxAge: 15 } });

    const response = await request("POST");

    expect(response.headers.get("Cache-Control")).toBeNull();
  });

  function setup(input: { routeCache?: CacheControlOptions; handlerCache?: CacheControlOptions; userId?: string; status?: 200 | 404 }) {
    container.registerInstance(AuthService, mock<AuthService>({ safeCurrentUser: input.userId ? mock({ userId: input.userId }) : undefined }));

    const app = new Hono();
    app.on(["GET", "POST"], "/resource", cacheControlMiddleware(input.routeCache), c => {
      if (input.handlerCache) setCacheControl(c, input.handlerCache);
      return c.text("body", input.status ?? 200);
    });

    return { request: (method = "GET") => app.request("/resource", { method }) };
  }
});
