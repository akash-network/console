import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import createError from "http-errors";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";
import { z } from "zod";

import type { LoggerService } from "@src/providers/logging.provider";
import { HonoErrorHandlerService } from "@src/services/hono-error-handler/hono-error-handler.service";
import type { AppEnv } from "@src/types/app-context";

describe(HonoErrorHandlerService.name, () => {
  it("labels its logs as the error handler's", () => {
    const { logger } = setup();

    expect(logger.setContext).toHaveBeenCalledWith("ErrorHandler");
  });

  it.each([
    { name: "an http error", error: createError(404, "Validator not found"), status: 404 },
    { name: "an HTTPException", error: new HTTPException(400, { message: "Malformed JSON" }), status: 400 },
    { name: "a failed validation", error: z.string().safeParse(1).error, status: 400 }
  ])("logs $name the caller caused as a warning", async ({ error, status }) => {
    const { respondTo, logger } = setup();

    const response = await respondTo(error);

    expect(response.status).toBe(status);
    expect(logger.warn).toHaveBeenCalledWith({ event: "REQUEST_REJECTED", error });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it.each([
    { name: "an http error", error: createError(500, "Broken"), status: 500 },
    { name: "an HTTPException", error: new HTTPException(503, { message: "Unavailable" }), status: 503 },
    { name: "an unexpected error", error: new Error("unexpected"), status: 500 }
  ])("logs $name of the server as an error", async ({ error, status }) => {
    const { respondTo, logger } = setup();

    const response = await respondTo(error);

    expect(response.status).toBe(status);
    expect(logger.error).toHaveBeenCalledWith(error);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("responds with the message and data of an http error", async () => {
    const { respondTo } = setup();

    const response = await respondTo(createError(404, "Validator not found", { data: { operatorAddress: "akashvaloper1missing" } }));

    expect(await response.json()).toEqual({
      error: "NotFoundError",
      message: "Validator not found",
      code: "not_found",
      type: "client_error",
      data: { operatorAddress: "akashvaloper1missing" }
    });
  });

  it("hides the message of an unexpected error", async () => {
    const { respondTo } = setup();

    const response = await respondTo(new Error("unexpected"));

    expect(await response.json()).toEqual({
      error: "InternalServerError",
      message: "Internal server error",
      code: "internal_server_error",
      type: "server_error"
    });
  });

  function setup() {
    const logger = mock<LoggerService>();
    const service = new HonoErrorHandlerService(logger);
    const respondTo = async (error: unknown) => {
      const app = new Hono<AppEnv>();
      app.get("/", c => service.handle(error, c));
      return await app.request("/");
    };

    return { respondTo, logger };
  }
});
