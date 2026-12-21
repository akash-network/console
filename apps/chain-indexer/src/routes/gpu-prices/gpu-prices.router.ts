import { container } from "tsyringe";

import {
  GPU_PRICE_KEY_DESCRIPTION,
  ListGpuPriceHistoryQuerySchema,
  ListGpuPriceHistoryResponseSchema,
  ListGpuPriceModelsResponseSchema
} from "@src/http-schemas/gpu-prices.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { resolveGpuPriceHistoryWindow } from "@src/services/gpu-prices/gpu-price-history-window";
import { GpuPricesService } from "@src/services/gpu-prices/gpu-prices.service";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

export const gpuPricesRouter = new OpenApiHonoHandler();

const listGpuPriceHistoryRoute = createRoute({
  method: "get",
  path: "/v1/gpu-prices/history",
  operationId: "listGpuPriceHistory",
  summary: "List a gpu's daily lease and bid prices, in USD per gpu per hour, over a window of UTC days",
  description: GPU_PRICE_KEY_DESCRIPTION,
  tags: ["Network"],
  request: {
    query: ListGpuPriceHistoryQuerySchema
  },
  responses: {
    200: {
      description: "The window read and each of its days with a lease or a bid, oldest first",
      content: { "application/json": { schema: ListGpuPriceHistoryResponseSchema } }
    },
    400: {
      description: "The window ends before it starts or spans more than 366 days"
    }
  }
});

const listGpuPriceModelsRoute = createRoute({
  method: "get",
  path: "/v1/gpu-prices/models",
  operationId: "listGpuPriceModels",
  summary: "List the gpus with a price history, with the prices of the last day each had a lease or a bid",
  description: GPU_PRICE_KEY_DESCRIPTION,
  tags: ["Network"],
  responses: {
    200: {
      description: "Every gpu by key",
      content: { "application/json": { schema: ListGpuPriceModelsResponseSchema } }
    }
  }
});

gpuPricesRouter.openapi(listGpuPriceHistoryRoute, async function routeListGpuPriceHistory(c) {
  const window = resolveGpuPriceHistoryWindow(c.req.valid("query"), new Date());
  const days = await container.resolve(GpuPricesService).history(window);
  return c.json({ data: { ...window, days } }, 200);
});

gpuPricesRouter.openapi(listGpuPriceModelsRoute, async function routeListGpuPriceModels(c) {
  return c.json({ data: { models: await container.resolve(GpuPricesService).models() } }, 200);
});
