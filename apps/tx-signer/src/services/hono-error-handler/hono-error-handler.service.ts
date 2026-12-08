import { createOtelLogger } from "@akashnetwork/logging/otel";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { BadRequest, isHttpError } from "http-errors";
import { inject, singleton } from "tsyringe";
import { ZodError } from "zod";

import { MessageExecutionFailedError } from "@src/lib/signing-stargate-client-factory/message-execution-failed.error";
import { ChainErrorService } from "@src/services/chain-error/chain-error.service";
import type { AppContext } from "@src/types/app-context";

@singleton()
export class HonoErrorHandlerService {
  private readonly logger = createOtelLogger({ context: "ErrorHandler" });

  constructor(@inject(ChainErrorService) private readonly chainErrorService: ChainErrorService) {
    this.handle = this.handle.bind(this);
  }

  async handle(error: unknown, c: AppContext): Promise<Response> {
    this.logger.error(error);

    return this.respond(error, c);
  }

  private respond(error: unknown, c: AppContext): Response {
    if (error instanceof HTTPException) {
      return c.json(
        {
          error: error.name || "HTTPException",
          message: error.message,
          code: this.getErrorCode(error),
          type: this.getErrorType(error)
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
          code: this.getErrorCode(error),
          type: this.getErrorType(error),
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

    if (error instanceof Error) {
      const chainErrorStatus = this.chainErrorService.getChainErrorStatus(error.message);
      if (chainErrorStatus) {
        return c.json(
          {
            error: error.name,
            message: error.message,
            code: this.getErrorCode({ status: chainErrorStatus }),
            type: this.getErrorType({ status: chainErrorStatus })
          },
          { status: chainErrorStatus }
        );
      }
    }

    if (error instanceof MessageExecutionFailedError) {
      return this.respond(new BadRequest(error.message), c);
    }

    const message = error instanceof Error ? error.message : "Internal server error";
    return c.json(
      {
        error: "InternalServerError",
        message,
        code: "internal_server_error",
        type: "server_error"
      },
      { status: 500 }
    );
  }

  private getErrorCode(error: { status?: number }): string {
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
        return "gateway_timeout";
      default:
        return "unknown_error";
    }
  }

  private getErrorType(error: { status?: number }): string {
    if (error.status && error.status >= 500) {
      return "server_error";
    }
    if (error.status && error.status >= 400) {
      return "client_error";
    }
    return "unknown_error";
  }
}
