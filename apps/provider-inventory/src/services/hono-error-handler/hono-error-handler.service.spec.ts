import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import createError from "http-errors";

import type { AppEnv } from "@src/types/app-context";
import { HonoErrorHandlerService } from "./hono-error-handler.service";

describe(HonoErrorHandlerService.name, () => {
  it("responds with the status and data of an http error", async () => {
    const { request } = setup();

    const response = await request("/not-found");

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: "NotFoundError",
      message: "Provider not found",
      code: "not_found",
      type: "client_error",
      data: { owner: "akash1missing" }
    });
  });

  it("responds 500 with an internal server error for an unexpected error", async () => {
    const { request } = setup();

    const response = await request("/fail");

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "InternalServerError",
      message: "Internal server error",
      code: "internal_server_error",
      type: "server_error"
    });
  });

  function setup() {
    const app = new Hono<AppEnv>();
    app.get("/not-found", () => {
      throw createError(404, "Provider not found", { data: { owner: "akash1missing" } });
    });
    app.get("/fail", () => {
      throw new Error("unexpected");
    });
    app.onError(new HonoErrorHandlerService().handle);

    return { request: (path: string) => app.request(path) };
  }
});
