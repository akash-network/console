import { container } from "tsyringe";

import { ListAddressProposalVotesResponseSchema } from "@src/http-schemas/address-proposal-votes.schema";
import { ListAddressTransactionsParamsSchema } from "@src/http-schemas/address-transactions.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { AddressProposalVotesService } from "@src/services/address-proposal-votes/address-proposal-votes.service";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

export const addressProposalVotesRouter = new OpenApiHonoHandler();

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

addressProposalVotesRouter.openapi(listAddressProposalVotesRoute, async function routeListAddressProposalVotes(c) {
  return c.json({ data: await container.resolve(AddressProposalVotesService).list(c.req.valid("param").address) }, 200);
});
