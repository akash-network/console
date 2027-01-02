import { z } from "@hono/zod-openapi";
import { AxiosError } from "axios";
import { HTTPException } from "hono/http-exception";
import createHttpError from "http-errors";
import { PostgresError } from "postgres";
import { DatabaseError } from "sequelize";
import { describe, expect, it, vi } from "vitest";

import type { AppContext } from "../../types/app-context";
import { HonoErrorHandlerService } from "./hono-error-handler.service";

describe(HonoErrorHandlerService.name, () => {
  describe("when error is HTTPException instance", () => {
    it("handles HTTPException with 400 status for malformed JSON", async () => {
      const { service, mockContext, json } = setup();
      const error = new HTTPException(400, { message: "Malformed JSON in request body" });

      await service.handle(error, mockContext);

      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.any(String),
          message: "Malformed JSON in request body",
          code: "bad_request",
          type: "client_error"
        }),
        { status: 400 }
      );
    });

    it("handles HTTPException with 401 status", async () => {
      const { service, mockContext, json } = setup();
      const error = new HTTPException(401, { message: "Unauthorized" });

      await service.handle(error, mockContext);

      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "Unauthorized",
          code: "unauthorized",
          type: "client_error"
        }),
        { status: 401 }
      );
    });

    it("handles HTTPException with 404 status", async () => {
      const { service, mockContext, json } = setup();
      const error = new HTTPException(404, { message: "Not found" });

      await service.handle(error, mockContext);

      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "Not found",
          code: "not_found",
          type: "client_error"
        }),
        { status: 404 }
      );
    });

    it("handles HTTPException with 500 status", async () => {
      const { service, mockContext, json } = setup();
      const error = new HTTPException(500, { message: "Internal server error" });

      await service.handle(error, mockContext);

      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "Internal server error",
          type: "server_error"
        }),
        { status: 500 }
      );
    });
  });

  describe("when an HttpError carries errorCode/errorType properties", () => {
    it("serializes them instead of the status-derived fallbacks", async () => {
      const { service, mockContext, body } = setup();
      const error = createHttpError(409, "This payment was already requested with different parameters.", {
        errorCode: "idempotency_key_mismatch",
        errorType: "payment_error"
      });

      await service.handle(error, mockContext);

      expect(body).toHaveBeenCalledWith(expect.stringContaining('"code":"idempotency_key_mismatch"'), expect.objectContaining({ status: 409 }));
      expect(body).toHaveBeenCalledWith(expect.stringContaining('"type":"payment_error"'), expect.anything());
    });
  });

  describe("when an HttpError carries headers", () => {
    it("forwards them on the response alongside the payment_required code", async () => {
      const { service, mockContext, body } = setup();
      const error = createHttpError(402, "Not enough balance to cover the deployment deposit.", { headers: { "Retry-After": "300" } });

      await service.handle(error, mockContext);

      expect(body).toHaveBeenCalledWith(
        expect.stringContaining('"code":"payment_required"'),
        expect.objectContaining({ status: 402, headers: expect.objectContaining({ "Retry-After": "300" }) })
      );
    });
  });

  describe("when an HttpError reports that an upstream is unavailable", () => {
    it.each([502, 503, 504])("reports a %i as service_unavailable", async status => {
      const { service, mockContext, body } = setup();
      const error = createHttpError(status, "Provider is temporarily unavailable");

      await service.handle(error, mockContext);

      expect(body).toHaveBeenCalledWith(expect.stringContaining('"code":"service_unavailable"'), expect.objectContaining({ status }));
    });
  });

  describe("when an upstream refuses the connection", () => {
    it("answers service unavailable without the upstream's address", async () => {
      const { service, mockContext, json } = setup();
      const error = new AxiosError("connect ECONNREFUSED 216.153.61.186:443", "ECONNREFUSED");

      await service.handle(error, mockContext);

      expect(json).toHaveBeenCalledWith(
        {
          error: "ServiceUnavailableError",
          message: "Service temporarily unavailable",
          code: "service_unavailable",
          type: "server_error"
        },
        { status: 503 }
      );
    });
  });

  describe("when error contains non-JSON values", () => {
    it("handles bigint values in http errors", async () => {
      const { service, mockContext, body } = setup();
      const error = createHttpError(400);
      Object.assign(error, { data: { bigintValue: BigInt(123) } });

      await expect(service.handle(error, mockContext)).resolves.toEqual(expect.any(Response));
      expect(body).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          status: 400,
          headers: {
            "Content-Type": expect.stringContaining("application/json")
          }
        })
      );
    });

    it("handles bigint values in ZodError", async () => {
      const { service, mockContext, body } = setup();
      const result = z.coerce.bigint().positive().safeParse("-123");

      expect(result.error).toBeDefined();
      await expect(service.handle(result.error!, mockContext)).resolves.toEqual(expect.any(Response));
      expect(body).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          status: 400,
          headers: {
            "Content-Type": expect.stringContaining("application/json")
          }
        })
      );
    });
  });

  describe("when the database refuses a character it cannot store", () => {
    it.each([
      { case: "thrown by the driver", error: postgresError("22021") },
      { case: "wrapped by the query builder", error: new Error("Failed query", { cause: postgresError("22021") }) }
    ])("answers a validation error when $case", async ({ error }) => {
      const { service, mockContext, json } = setup();

      await service.handle(error, mockContext);

      expect(json).toHaveBeenCalledWith(
        {
          error: "BadRequestError",
          message: "The request holds a character that cannot be stored",
          code: "validation_error",
          type: "validation_error"
        },
        { status: 400 }
      );
    });
  });

  it("answers 503 when a chain query outlasts its time limit", async () => {
    const { service, mockContext, json } = setup();

    await service.handle(chainDatabaseError("57014"), mockContext);

    expect(json).toHaveBeenCalledWith(
      {
        error: "ServiceUnavailableError",
        message: "Database query timed out",
        code: "database_timeout",
        type: "service_unavailable"
      },
      { status: 503 }
    );
  });

  it.each([
    { case: "another chain database error", error: chainDatabaseError("42P01") },
    { case: "a chain database error without a code", error: new DatabaseError(Object.assign(new Error("Unexpected"), { sql: "" })) },
    { case: "another database error", error: postgresError("23505") },
    { case: "an error it does not recognize", error: new Error("Unexpected") }
  ])("answers an internal server error for $case", async ({ error }) => {
    const { service, mockContext, json } = setup();

    await service.handle(error, mockContext);

    expect(json).toHaveBeenCalledWith(expect.objectContaining({ code: "internal_server_error", type: "server_error" }), { status: 500 });
  });

  function postgresError(code: string) {
    return Object.assign(new PostgresError(""), { code });
  }

  function chainDatabaseError(code: string) {
    return new DatabaseError(Object.assign(new Error("Query failed"), { sql: "", code }));
  }

  function setup() {
    const service = new HonoErrorHandlerService();
    const body = vi.fn(() => new Response());
    const json = vi.fn((data: unknown, options?: { status?: number }) => new Response(JSON.stringify(data), { status: options?.status || 200 }));
    const mockContext = { body, json } as unknown as AppContext;

    return { service, mockContext, body, json };
  }
});
