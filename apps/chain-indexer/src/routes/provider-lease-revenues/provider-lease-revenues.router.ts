import { container } from "tsyringe";

import { ListProviderLeaseRevenuesQuerySchema, ListProviderLeaseRevenuesResponseSchema } from "@src/http-schemas/provider-lease-revenues.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";
import { ProviderLeaseRevenuesService } from "@src/services/provider-lease-revenues/provider-lease-revenues.service";

export const providerLeaseRevenuesRouter = new OpenApiHonoHandler();

const listProviderLeaseRevenuesRoute = createRoute({
  method: "get",
  path: "/v1/provider-lease-revenues",
  operationId: "listProviderLeaseRevenues",
  summary: "List what each provider earned from the leases of deployments leased through transactions with a memo",
  tags: ["Providers"],
  request: {
    query: ListProviderLeaseRevenuesQuerySchema
  },
  responses: {
    200: {
      description: "Each provider's earnings in dollars, highest first",
      content: {
        "application/json": {
          schema: ListProviderLeaseRevenuesResponseSchema
        }
      }
    }
  }
});

providerLeaseRevenuesRouter.openapi(listProviderLeaseRevenuesRoute, async function routeListProviderLeaseRevenues(c) {
  return c.json({ data: await container.resolve(ProviderLeaseRevenuesService).list(c.req.valid("query")) }, 200);
});
