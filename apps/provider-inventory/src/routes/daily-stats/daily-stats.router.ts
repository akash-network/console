import { container } from "tsyringe";

import { DailyStatsController } from "@src/controllers/daily-stats/daily-stats.controller";
import {
  GpuDailyStatsRequestSchema,
  GpuDailyStatsResponseSchema,
  ProviderDailyStatsRequestSchema,
  ProviderDailyStatsResponseSchema
} from "@src/http-schemas/daily-stats.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/lib/open-api-hono-handler/open-api-hono-handler";

export const dailyStatsRouter = new OpenApiHonoHandler();

const getProviderDailyStatsRoute = createRoute({
  method: "get",
  path: "/v1/provider-daily-stats",
  summary: "Network capacity and usage per UTC day, summed over the providers recorded that day",
  tags: ["Daily Stats"],
  security: [],
  request: {
    query: ProviderDailyStatsRequestSchema
  },
  responses: {
    200: {
      description: "Returns one entry per day in the window that has recorded providers",
      content: {
        "application/json": {
          schema: ProviderDailyStatsResponseSchema
        }
      }
    },
    400: {
      description: "Invalid query parameters"
    }
  }
});

const getGpuDailyStatsRoute = createRoute({
  method: "get",
  path: "/v1/gpu-daily-stats",
  summary: "GPU supply and usage per UTC day and GPU model",
  tags: ["Daily Stats"],
  security: [],
  request: {
    query: GpuDailyStatsRequestSchema
  },
  responses: {
    200: {
      description: "Returns one entry per day and GPU model in the window",
      content: {
        "application/json": {
          schema: GpuDailyStatsResponseSchema
        }
      }
    },
    400: {
      description: "Invalid query parameters"
    }
  }
});

dailyStatsRouter.openapi(getProviderDailyStatsRoute, async function routeGetProviderDailyStats(c) {
  const response = await container.resolve(DailyStatsController).getProviderDailyStats(c.req.valid("query"));
  return c.json(response, 200);
});

dailyStatsRouter.openapi(getGpuDailyStatsRoute, async function routeGetGpuDailyStats(c) {
  const response = await container.resolve(DailyStatsController).getGpuDailyStats(c.req.valid("query"));
  return c.json(response, 200);
});
