import { container } from "tsyringe";

import { ListProviderLeasesParamsSchema, ListProviderLeasesQuerySchema, ListProviderLeasesResponseSchema } from "@src/http-schemas/provider-leases.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";
import { ProviderLeasesService } from "@src/services/provider-leases/provider-leases.service";

export const providerLeasesRouter = new OpenApiHonoHandler();

const listProviderLeasesRoute = createRoute({
  method: "get",
  path: "/v1/providers/{owner}/leases",
  operationId: "listProviderLeases",
  summary: "List a provider's leases with their lifetimes and prices",
  tags: ["Providers"],
  request: {
    params: ListProviderLeasesParamsSchema,
    query: ListProviderLeasesQuerySchema
  },
  responses: {
    200: {
      description: "A page of the provider's leases, newest first, and the cursor of the next page",
      content: {
        "application/json": {
          schema: ListProviderLeasesResponseSchema
        }
      }
    }
  }
});

providerLeasesRouter.openapi(listProviderLeasesRoute, async function routeListProviderLeases(c) {
  const { owner } = c.req.valid("param");
  return c.json({ data: await container.resolve(ProviderLeasesService).list(owner, c.req.valid("query")) }, 200);
});
