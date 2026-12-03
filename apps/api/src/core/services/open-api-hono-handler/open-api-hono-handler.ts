import { OpenAPIHono } from "@hono/zod-openapi";
import type { Env, Schema } from "hono";
import type { HonoOptions } from "hono/hono-base";
import { container } from "tsyringe";

import { HonoErrorHandlerService } from "@src/core/services/hono-error-handler/hono-error-handler.service";
import type { AppContext, AppEnv } from "@src/core/types/app-context";

export class OpenApiHonoHandler<E extends AppEnv = AppEnv, S extends Schema = Record<string, never>, BasePath extends string = "/"> extends OpenAPIHono<
  E,
  S,
  BasePath
> {
  constructor(init?: HonoOptions<Env>) {
    super({
      ...init,
      defaultHook: (result, c) => {
        if (!result.success && "error" in result) {
          return container.resolve(HonoErrorHandlerService).handle(result.error, c as unknown as AppContext);
        }
      }
    });
  }
}
