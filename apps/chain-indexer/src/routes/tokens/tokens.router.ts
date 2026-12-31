import createError from "http-errors";
import { container } from "tsyringe";

import { ListTokenHoldersQuerySchema, ListTokenHoldersResponseSchema, ListTokensResponseSchema } from "@src/http-schemas/tokens.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";
import { TokensRepository } from "@src/services/tokens/tokens.repository";
import { TokensService } from "@src/services/tokens/tokens.service";

export const tokensRouter = new OpenApiHonoHandler();

const listTokensRoute = createRoute({
  method: "get",
  path: "/v1/tokens",
  operationId: "listTokens",
  summary: "List the tokens on Akash with their origin, supply, holders and price",
  tags: ["Tokens"],
  responses: {
    200: {
      description: "Every token the chain knows, also those nobody holds any more",
      content: {
        "application/json": {
          schema: ListTokensResponseSchema
        }
      }
    },
    404: {
      description: "The jobs role has not read the supply yet"
    }
  }
});

tokensRouter.openapi(listTokensRoute, async function routeListTokens(c) {
  const tokens = await container.resolve(TokensService).list();
  if (!tokens) {
    throw createError(404, "The tokens are not available yet");
  }
  return c.json({ data: tokens }, 200);
});

const listTokenHoldersRoute = createRoute({
  method: "get",
  path: "/v1/token-holders",
  operationId: "listTokenHolders",
  summary: "List the accounts that hold the most of a token other than AKT",
  tags: ["Tokens"],
  request: {
    query: ListTokenHoldersQuerySchema
  },
  responses: {
    200: {
      description: "The balances as of the latest indexed block",
      content: {
        "application/json": {
          schema: ListTokenHoldersResponseSchema
        }
      }
    }
  }
});

tokensRouter.openapi(listTokenHoldersRoute, async function routeListTokenHolders(c) {
  const { denom, limit } = c.req.valid("query");
  return c.json({ data: await container.resolve(TokensRepository).listHolders(denom, limit) }, 200);
});
