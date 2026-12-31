import createError from "http-errors";
import { container } from "tsyringe";

import {
  GetBlockParamsSchema,
  GetBlockResponseSchema,
  GetBlockSignaturesResponseSchema,
  GetBlockStatsResponseSchema,
  ListBlocksQuerySchema,
  ListBlocksResponseSchema
} from "@src/http-schemas/blocks.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { BlockQueryService } from "@src/services/block-query/block-query.service";
import { BlockSignaturesService } from "@src/services/block-signatures/block-signatures.service";
import { BlockStatsService } from "@src/services/block-stats/block-stats.service";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

export const blocksRouter = new OpenApiHonoHandler();

const listBlocksRoute = createRoute({
  method: "get",
  path: "/v1/blocks",
  operationId: "listBlocks",
  summary: "List blocks, newest first",
  tags: ["Blocks"],
  request: {
    query: ListBlocksQuerySchema
  },
  responses: {
    200: {
      description: "The most recent blocks, or those below a height, newest first",
      content: {
        "application/json": {
          schema: ListBlocksResponseSchema
        }
      }
    }
  }
});

blocksRouter.openapi(listBlocksRoute, async function routeListBlocks(c) {
  return c.json({ data: await container.resolve(BlockQueryService).list(c.req.valid("query")) }, 200);
});

const getBlockRoute = createRoute({
  method: "get",
  path: "/v1/blocks/{height}",
  operationId: "getBlock",
  summary: "Get a block with its transactions",
  tags: ["Blocks"],
  request: {
    params: GetBlockParamsSchema
  },
  responses: {
    200: {
      description: "The block at that height with its transactions and their message types",
      content: {
        "application/json": {
          schema: GetBlockResponseSchema
        }
      }
    },
    404: {
      description: "The height is not indexed"
    }
  }
});

blocksRouter.openapi(getBlockRoute, async function routeGetBlock(c) {
  const { height } = c.req.valid("param");
  const block = await container.resolve(BlockQueryService).getByHeight(height);
  if (!block) {
    throw createError(404, "Block not found");
  }
  return c.json({ data: block }, 200);
});

const getBlockSignaturesRoute = createRoute({
  method: "get",
  path: "/v1/blocks/{height}/signatures",
  // eslint-disable-next-line akash/operation-id-format
  operationId: "getBlockSignatures",
  summary: "Get the validators that signed or missed a block",
  tags: ["Blocks"],
  request: {
    params: GetBlockParamsSchema
  },
  responses: {
    200: {
      description: "The validators of the block's set by whether they signed it; signatures are kept for recent blocks only",
      content: {
        "application/json": {
          schema: GetBlockSignaturesResponseSchema
        }
      }
    },
    404: {
      description: "The height is not indexed"
    }
  }
});

blocksRouter.openapi(getBlockSignaturesRoute, async function routeGetBlockSignatures(c) {
  const signatures = await container.resolve(BlockSignaturesService).getByHeight(c.req.valid("param").height);
  if (!signatures) {
    throw createError(404, "Block not found");
  }
  return c.json({ data: signatures }, 200);
});

const getBlockStatsRoute = createRoute({
  method: "get",
  path: "/v1/block-stats",
  // eslint-disable-next-line akash/operation-id-format
  operationId: "getBlockStats",
  summary: "Count the blocks and transactions of the latest 24 hours",
  tags: ["Blocks"],
  responses: {
    200: {
      description: "The newest block, and the blocks, transactions and average block time of the 24 hours before it",
      content: {
        "application/json": {
          schema: GetBlockStatsResponseSchema
        }
      }
    }
  }
});

blocksRouter.openapi(getBlockStatsRoute, async function routeGetBlockStats(c) {
  return c.json({ data: await container.resolve(BlockStatsService).get() }, 200);
});
