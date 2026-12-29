import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { isHttpError } from "http-errors";
import { inject, singleton } from "tsyringe";
import { ZodError } from "zod";

import { LoggerService } from "@src/providers/logging.provider";
import type { AppContext } from "@src/types/app-context";

@singleton()
export class HonoErrorHandlerService {
  readonly #logger: LoggerService;

  constructor(@inject(LoggerService) logger: LoggerService) {
    this.#logger = logger;
    this.#logger.setContext("ErrorHandler");
    this.handle = this.handle.bind(this);
  }

  async handle(error: unknown, c: AppContext): Promise<Response> {
    this.#log(error);

    if (error instanceof HTTPException) {
      return c.json(
        {
          error: error.name || "HTTPException",
          message: error.message,
          code: this.#getErrorCode(error),
          type: this.#getErrorType(error)
        },
        { status: error.status }
      );
    }

    if (isHttpError(error)) {
      const { name } = error.constructor;
      return c.json(
        {
          error: name,
          message: error.message,
          code: this.#getErrorCode(error),
          type: this.#getErrorType(error),
          data: error.data
        },
        { status: error.status as ContentfulStatusCode }
      );
    }

    if (error instanceof ZodError) {
      return c.json(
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

  /** Anyone can send a bad request, so only a server error is logged at the level that raises an alert. */
  #log(error: unknown): void {
    if (isClientError(error)) {
      this.#logger.warn({ event: "REQUEST_REJECTED", error });
    } else {
      this.#logger.error(error);
    }
  }

  #getErrorCode(error: { status?: number }): string {
    switch (error.status) {
      case 400:
        return "bad_request";
      case 401:
        return "unauthorized";
      case 403:
        return "forbidden";
      case 404:
        return "not_found";
      case 409:
        return "conflict";
      case 429:
        return "rate_limited";
      case 502:
      case 503:
        return "service_unavailable";
      default:
        return "unknown_error";
    }
  }

  #getErrorType(error: { status?: number }): string {
    if (error.status && error.status >= 500) {
      return "server_error";
    }
    if (error.status && error.status >= 400) {
      return "client_error";
    }
    return "unknown_error";
  }
}

function isClientError(error: unknown): boolean {
  if (error instanceof ZodError) return true;
  return (error instanceof HTTPException || isHttpError(error)) && error.status < 500;
}
