import { createOtelLogger } from "@akashnetwork/logging/otel";
import { ForbiddenError } from "@casl/ability";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { isHttpError } from "http-errors";
import { ConnectionAcquireTimeoutError, ConnectionError, DatabaseError } from "sequelize";
import { singleton } from "tsyringe";
import { ZodError } from "zod";

import { isUnreachableUpstreamError } from "@src/core/lib/unreachable-upstream/unreachable-upstream";
import { getPostgresError } from "@src/core/repositories/base.repository";
import type { AppContext } from "../../types/app-context";

const CHARACTER_NOT_IN_REPERTOIRE_CODE = "22021";
const QUERY_CANCELED_CODE = "57014";

@singleton()
export class HonoErrorHandlerService {
  private readonly logger = createOtelLogger({ context: "ErrorHandler" });

  constructor() {
    this.handle = this.handle.bind(this);
  }

  async handle(error: unknown, c: AppContext): Promise<Response> {
    this.logger.error(error);

    // Handle Hono's HTTPException (e.g., malformed JSON from validators)
    if (error instanceof HTTPException) {
      const errorCode = this.getErrorCode(error);
      const errorType = this.getErrorType(error);

      return c.json(
        {
          error: error.name || "HTTPException",
          message: error.message,
          code: errorCode,
          type: errorType
        },
        { status: error.status }
      );
    }

    if (isHttpError(error)) {
      const { name } = error.constructor;
      const errorCode = error.data?.errorCode || error.errorCode || this.getErrorCode(error);
      const errorType = error.data?.errorType || error.errorType || this.getErrorType(error);

      return this.unsafeJson(
        c,
        {
          error: name,
          message: error.message,
          code: errorCode,
          type: errorType,
          data: error.data
        },
        { status: error.status as ContentfulStatusCode, headers: error.headers }
      );
    }

    if (error instanceof ZodError) {
      return this.unsafeJson(
        c,
        {
          error: "BadRequestError",
          message: "Validation error",
          code: "validation_error",
          type: "validation_error",
          data: error.issues
        },
        { status: 400 }
      );
    }

    if (error instanceof ForbiddenError) {
      return c.json(
        {
          error: "ForbiddenError",
          message: "Forbidden",
          code: "forbidden",
          type: "authorization_error"
        },
        { status: 403 }
      );
    }

    if (error instanceof ConnectionAcquireTimeoutError || error instanceof ConnectionError) {
      return c.json(
        {
          error: "BadGatewayError",
          message: "Database connection timeout",
          code: "database_timeout",
          type: "service_unavailable"
        },
        { status: 502 }
      );
    }

    if (isCanceledChainQuery(error)) {
      return c.json(
        {
          error: "ServiceUnavailableError",
          message: "Database query timed out",
          code: "database_timeout",
          type: "service_unavailable"
        },
        { status: 503 }
      );
    }

    if (isUnreachableUpstreamError(error)) {
      return c.json(
        {
          error: "ServiceUnavailableError",
          message: "Service temporarily unavailable",
          code: "service_unavailable",
          type: "server_error"
        },
        { status: 503 }
      );
    }

    if (getPostgresError(error)?.code === CHARACTER_NOT_IN_REPERTOIRE_CODE) {
      return c.json(
        {
          error: "BadRequestError",
          message: "The request holds a character that cannot be stored",
          code: "validation_error",
          type: "validation_error"
        },
        { status: 400 }
      );
    }

    return c.json(
      {
        error: "InternalServerError",
        message: "Internal server error",
        code: "internal_server_error",
        type: "server_error"
      },
      { status: 500 }
    );
  }

  private getErrorCode(error: { status?: number; message?: string }): string {
    // HTTP status-based codes (primary method)
    switch (error.status) {
      case 400:
        return "bad_request";
      case 401:
        return "unauthorized";
      case 402:
        return "payment_required";
      case 403:
        return "forbidden";
      case 404:
        return "not_found";
      case 409:
        return "conflict";
      case 429:
        return "rate_limited";
      case 502:
        return "service_unavailable";
      case 503:
        return "service_unavailable";
      case 504:
        return "service_unavailable";
      default:
        return "unknown_error";
    }
  }

  private getErrorType(error: { status?: number }): string {
    // Determine error type based on HTTP status
    if (error.status && error.status >= 500) {
      return "server_error";
    } else if (error.status && error.status >= 400) {
      return "client_error";
    }

    return "unknown_error";
  }

  /**
   * c.json doesn't serialize bigint values, so we use this method to serialize the response.
   */
  private unsafeJson(c: AppContext, json: unknown, responseInit: { status: ContentfulStatusCode; headers?: Record<string, string> }) {
    return c.body(JSON.stringify(json, replaceNonJsonValues), {
      ...responseInit,
      headers: {
        ...responseInit.headers,
        "Content-Type": "application/json; charset=UTF-8"
      }
    });
  }
}

function replaceNonJsonValues(_: string, value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  return value;
}

function isCanceledChainQuery(error: unknown): boolean {
  return error instanceof DatabaseError && "code" in error.original && error.original.code === QUERY_CANCELED_CODE;
}
