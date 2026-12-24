import createError from "http-errors";
import { container } from "tsyringe";

import { GetValidatorUptimeParamsSchema, GetValidatorUptimeResponseSchema, ListValidatorUptimeResponseSchema } from "@src/http-schemas/validator-uptime.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";
import { ValidatorUptimeService } from "@src/services/validator-uptime/validator-uptime.service";

export const validatorUptimeRouter = new OpenApiHonoHandler();

const listValidatorUptimeRoute = createRoute({
  method: "get",
  path: "/v1/validator-uptime",
  operationId: "listValidatorUptime",
  summary: "List every validator's signed and missed blocks over the uptime window",
  tags: ["Validators"],
  responses: {
    200: {
      description: "The uptime window and each validator that was in a counted set",
      content: {
        "application/json": {
          schema: ListValidatorUptimeResponseSchema
        }
      }
    }
  }
});

validatorUptimeRouter.openapi(listValidatorUptimeRoute, async function routeListValidatorUptime(c) {
  return c.json({ data: await container.resolve(ValidatorUptimeService).list() }, 200);
});

const getValidatorUptimeRoute = createRoute({
  method: "get",
  path: "/v1/validators/{address}/uptime",
  // eslint-disable-next-line akash/operation-id-format
  operationId: "getValidatorUptime",
  summary: "Get a validator's uptime over the window and its signatures of the latest blocks",
  tags: ["Validators"],
  request: {
    params: GetValidatorUptimeParamsSchema
  },
  responses: {
    200: {
      description: "The validator's signed and missed blocks over the window, and what it did at each of the latest heights",
      content: {
        "application/json": {
          schema: GetValidatorUptimeResponseSchema
        }
      }
    },
    404: {
      description: "No indexed validator or commit signature has that address"
    }
  }
});

validatorUptimeRouter.openapi(getValidatorUptimeRoute, async function routeGetValidatorUptime(c) {
  const { address } = c.req.valid("param");
  const uptime = await container.resolve(ValidatorUptimeService).get(address);
  if (!uptime) {
    throw createError(404, "Validator not found");
  }
  return c.json({ data: uptime }, 200);
});
