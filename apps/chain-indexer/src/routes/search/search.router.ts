import { container } from "tsyringe";

import { SearchQuerySchema, SearchResponseSchema } from "@src/http-schemas/search.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";
import { SearchService } from "@src/services/search/search.service";

export const searchRouter = new OpenApiHonoHandler();

const searchRoute = createRoute({
  method: "get",
  path: "/v1/search",
  operationId: "listSearchResults",
  summary: "Find the blocks, transactions, accounts, validators and proposals a query names",
  tags: ["Search"],
  request: {
    query: SearchQuerySchema
  },
  responses: {
    200: {
      description: "The entities the query names",
      content: {
        "application/json": {
          schema: SearchResponseSchema
        }
      }
    }
  }
});

searchRouter.openapi(searchRoute, async function routeSearch(c) {
  return c.json({ data: await container.resolve(SearchService).search(c.req.valid("query").q) }, 200);
});
