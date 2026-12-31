import { container } from "tsyringe";

import { ListPricesQuerySchema, ListPricesResponseSchema } from "@src/http-schemas/prices.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";
import { PriceQueryService } from "@src/services/price-query/price-query.service";

export const pricesRouter = new OpenApiHonoHandler();

const listPricesRoute = createRoute({
  method: "get",
  path: "/v1/prices",
  operationId: "listPrices",
  summary: "List a token's daily close in dollars",
  tags: ["Network"],
  request: {
    query: ListPricesQuerySchema
  },
  responses: {
    200: {
      description: "The recorded daily closes of the denom's token in the window, oldest first",
      content: {
        "application/json": {
          schema: ListPricesResponseSchema
        }
      }
    }
  }
});

pricesRouter.openapi(listPricesRoute, async function routeListPrices(c) {
  const query = c.req.valid("query");
  return c.json({ data: { denom: query.denom, prices: await container.resolve(PriceQueryService).list(query) } }, 200);
});
