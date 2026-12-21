import { container } from "tsyringe";

import { BlockController } from "@src/block/controllers/block/block.controller";
import {
  GetBlockByHeightParamsSchema,
  GetBlockByHeightResponseSchema,
  ListBlocksQuerySchema,
  ListBlocksResponseSchema
} from "@src/block/http-schemas/block.schema";
import { BlockSettlementService } from "@src/block/services/block-settlement/block-settlement.service";
import { createRoute } from "@src/core/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/core/services/open-api-hono-handler/open-api-hono-handler";
import { SECURITY_NONE } from "@src/core/services/openapi-docs/openapi-security";
import { type CacheConfig, IMMUTABLE_CACHE, NO_STORE_CACHE, setCacheControl } from "@src/middlewares/cacheControlMiddleware/cacheControlMiddleware";

export const blocksRouter = new OpenApiHonoHandler();

const LATEST_BLOCKS_CACHE: CacheConfig = { maxAge: 15, staleWhileRevalidate: 15 };

const listBlocksRoute = createRoute({
  method: "get",
  path: "/v1/blocks",
  summary: "Get a list of recent blocks.",
  tags: ["Blocks"],
  security: SECURITY_NONE,
  cache: LATEST_BLOCKS_CACHE,
  request: {
    query: ListBlocksQuerySchema
  },
  responses: {
    200: {
      description: "Returns block list",
      content: {
        "application/json": {
          schema: ListBlocksResponseSchema
        }
      }
    }
  }
});
blocksRouter.openapi(listBlocksRoute, async function routeListBlocks(c) {
  const { limit } = c.req.valid("query");
  const blocks = await container.resolve(BlockController).getBlocks(limit);

  return c.json(blocks);
});

const getBlockByHeightRoute = createRoute({
  method: "get",
  path: "/v1/blocks/{height}",
  summary: "Get a block by height.",
  operationId: "getBlock",
  tags: ["Blocks"],
  security: SECURITY_NONE,
  request: {
    params: GetBlockByHeightParamsSchema
  },
  responses: {
    200: {
      description: "Returns predicted block date",
      content: {
        "application/json": {
          schema: GetBlockByHeightResponseSchema
        }
      }
    },
    404: {
      description: "Block not found"
    },
    400: {
      description: "Invalid height"
    }
  }
});
blocksRouter.openapi(getBlockByHeightRoute, async function routeGetBlockByHeight(c) {
  const { height } = c.req.valid("param");

  const block = await container.resolve(BlockController).getBlockWithTransactionsByHeight(height);
  if (!block) {
    setCacheControl(c, NO_STORE_CACHE);
    return c.text("Block not found", 404);
  }

  if (await container.resolve(BlockSettlementService).isSettled(block.height)) {
    setCacheControl(c, IMMUTABLE_CACHE);
  }
  return c.json(block);
});
