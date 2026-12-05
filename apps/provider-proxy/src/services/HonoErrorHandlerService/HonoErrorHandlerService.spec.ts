import { mock } from "@akashnetwork/dev-config/test/mock";
import type { LoggerService } from "@akashnetwork/logging";
import { describe, expect, it, vi } from "bun:test";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";

import type { AppContext } from "../../types/AppContext";
import { HonoErrorHandlerService } from "./HonoErrorHandlerService";

describe(HonoErrorHandlerService.name, () => {
  it("returns 400 status error on ZodError", async () => {
    const service = setup();
    const error = new ZodError([]);
    const response = {};
    const json = vi.fn(() => response);

    const result = await service.handle(error, { json } as unknown as AppContext);

    expect(result).toEqual(response);
    expect(json).toHaveBeenCalledWith(
      {
        error: "BadRequestError",
        message: "Validation error",
        code: "validation_error",
        type: "validation_error",
        data: error.issues
      },
      { status: 400 }
    );
  });

  it("returns the response of an HTTPException", async () => {
    const service = setup();
    const error = new HTTPException(400, { message: "Malformed JSON in request body" });
    const json = vi.fn();

    const result = await service.handle(error, { json } as unknown as AppContext);

    expect(json).not.toHaveBeenCalled();
    expect(result.status).toBe(400);
    expect(await result.text()).toBe("Malformed JSON in request body");
  });

  it("returns 500 status error on unknown error", async () => {
    const service = setup();
    const error = new Error("Unknown error");
    const response = {};
    const json = vi.fn(() => response);

    const result = await service.handle(error, { json } as unknown as AppContext);

    expect(result).toEqual(response);
    expect(json).toHaveBeenCalledWith(
      {
        error: "InternalServerError",
        message: "Internal server error",
        code: "internal_server_error",
        type: "server_error"
      },
      { status: 500 }
    );
  });

  it("logs error", async () => {
    const logger = mock<LoggerService>();
    const service = setup({ logger });
    const error = new Error("Unknown error");
    const json = vi.fn();
    await service.handle(error, { json } as unknown as AppContext);

    expect(logger.error).toHaveBeenCalledWith({ error });
  });

  function setup(input?: { logger?: LoggerService }) {
    return new HonoErrorHandlerService(input?.logger ?? mock<LoggerService>());
  }
});
