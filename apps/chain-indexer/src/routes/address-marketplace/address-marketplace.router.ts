import { container } from "tsyringe";

import { ListAddressMarketplaceTotalsResponseSchema, ListAddressProposalVotesResponseSchema } from "@src/http-schemas/address-marketplace.schema";
import { ListAddressTransactionsParamsSchema } from "@src/http-schemas/address-transactions.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { AddressMarketplaceService } from "@src/services/address-marketplace/address-marketplace.service";
import { AddressProposalVotesService } from "@src/services/address-proposal-votes/address-proposal-votes.service";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

export const addressMarketplaceRouter = new OpenApiHonoHandler();

const listAddressMarketplaceTotalsRoute = createRoute({
  method: "get",
  path: "/v1/addresses/{address}/marketplace-totals",
  operationId: "listAddressMarketplaceTotals",
  summary: "Total what an address spends on deployments and earns as a provider",
  tags: ["Addresses", "Deployments", "Providers"],
  request: { params: ListAddressTransactionsParamsSchema },
  responses: {
    200: {
      description: "The address's deployments and lease costs, and the earnings of its provider, by hardware and token",
      content: { "application/json": { schema: ListAddressMarketplaceTotalsResponseSchema } }
    }
  }
});

addressMarketplaceRouter.openapi(listAddressMarketplaceTotalsRoute, async function routeListAddressMarketplaceTotals(c) {
  return c.json({ data: await container.resolve(AddressMarketplaceService).readTotals(c.req.valid("param").address) }, 200);
});

const listAddressProposalVotesRoute = createRoute({
  method: "get",
  path: "/v1/addresses/{address}/proposal-votes",
  operationId: "listAddressProposalVotes",
  summary: "List the votes an address cast on proposals",
  tags: ["Addresses", "Governance"],
  request: { params: ListAddressTransactionsParamsSchema },
  responses: {
    200: {
      description: "The address's vote on each proposal, empty for an address that never voted",
      content: { "application/json": { schema: ListAddressProposalVotesResponseSchema } }
    }
  }
});

addressMarketplaceRouter.openapi(listAddressProposalVotesRoute, async function routeListAddressProposalVotes(c) {
  return c.json({ data: await container.resolve(AddressProposalVotesService).list(c.req.valid("param").address) }, 200);
});
