import createError from "http-errors";
import { container } from "tsyringe";

import {
  GetNetworkStatsQuerySchema,
  GetNetworkStatsResponseSchema,
  ListIntradayNetworkStatsQuerySchema,
  ListIntradayNetworkStatsResponseSchema
} from "@src/http-schemas/network-stats.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { NetworkStatsService } from "@src/services/network-stats/network-stats.service";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

export const networkStatsRouter = new OpenApiHonoHandler();

const getNetworkStatsRoute = createRoute({
  method: "get",
  path: "/v1/network-stats",
  // eslint-disable-next-line akash/operation-id-format
  operationId: "getNetworkStats",
  summary: "Get the current network activity and the most recent closed days",
  tags: ["Network"],
  request: {
    query: GetNetworkStatsQuerySchema
  },
  responses: {
    200: {
      description: "Active leases, resources and spend as of the last aggregated block, plus per-day rollups",
      content: {
        "application/json": {
          schema: GetNetworkStatsResponseSchema
        }
      }
    },
    404: {
      description: "No block has been aggregated yet"
    }
  }
});

networkStatsRouter.openapi(getNetworkStatsRoute, async function routeGetNetworkStats(c) {
  const { days } = c.req.valid("query");
  const stats = await container.resolve(NetworkStatsService).getStats({ days });
  if (!stats) {
    throw createError(404, "Network stats are not available yet");
  }
  return c.json({ data: stats }, 200);
});

const listIntradayNetworkStatsRoute = createRoute({
  method: "get",
  path: "/v1/network-stats/intraday",
  operationId: "listIntradayNetworkStats",
  summary: "List the network totals of the last hours, one point per bucket of minutes",
  tags: ["Network"],
  request: {
    query: ListIntradayNetworkStatsQuerySchema
  },
  responses: {
    200: {
      description: "The totals as of the last block of each bucket, oldest first",
      content: {
        "application/json": {
          schema: ListIntradayNetworkStatsResponseSchema
        }
      }
    }
  }
});

networkStatsRouter.openapi(listIntradayNetworkStatsRoute, async function routeListIntradayNetworkStats(c) {
  return c.json({ data: { points: await container.resolve(NetworkStatsService).listIntraday(c.req.valid("query")) } }, 200);
});
