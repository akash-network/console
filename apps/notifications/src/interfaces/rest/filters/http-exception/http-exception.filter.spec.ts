import type { ArgumentsHost } from "@nestjs/common";
import type { Response } from "express";
import { ZodValidationException } from "nestjs-zod";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";
import { z } from "zod";

import type { LoggerService } from "@src/common/services/logger/logger.service";
import { HttpExceptionFilter } from "./http-exception.filter";

describe(HttpExceptionFilter.name, () => {
  it("responds to a request validation failure with the issues listed under errors", () => {
    const { filter, host, response } = setup();
    const zodError = z.object({ name: z.string() }).safeParse({}).error!;

    filter.catch(new ZodValidationException(zodError), host);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({
      statusCode: 400,
      message: "Validation failed",
      errors: {
        name: "ZodError",
        issues: [expect.objectContaining({ code: "invalid_type", path: ["name"] })]
      }
    });
  });

  function setup() {
    const response = mock<Response>();
    response.status.mockReturnValue(response);
    const host = mock<ArgumentsHost>({
      switchToHttp: () => mock<ReturnType<ArgumentsHost["switchToHttp"]>>({ getResponse: <T>() => response as T })
    });
    const filter = new HttpExceptionFilter(mock<LoggerService>());

    return { filter, host, response };
  }
});
