import { container } from "tsyringe";

import { ListAddressBalanceHistoryQuerySchema, ListAddressBalanceHistoryResponseSchema } from "@src/http-schemas/address-balance-ledger.schema";
import { ListAddressTransactionsParamsSchema } from "@src/http-schemas/address-transactions.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { AddressBalanceLedgerService } from "@src/services/address-balance-ledger/address-balance-ledger.service";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

export const addressBalanceLedgerRouter = new OpenApiHonoHandler();

const listAddressBalanceHistoryRoute = createRoute({
  method: "get",
  path: "/v1/addresses/{address}/balance-history",
  operationId: "listAddressBalanceHistory",
  summary: "List the changes to an address's balances",
  tags: ["Addresses"],
  request: {
    params: ListAddressTransactionsParamsSchema,
    query: ListAddressBalanceHistoryQuerySchema
  },
  responses: {
    200: {
      description: "A page of the address's balance changes, newest first, and the cursor of the next page",
      content: { "application/json": { schema: ListAddressBalanceHistoryResponseSchema } }
    }
  }
});

addressBalanceLedgerRouter.openapi(listAddressBalanceHistoryRoute, async function routeListAddressBalanceHistory(c) {
  const { address } = c.req.valid("param");
  return c.json({ data: await container.resolve(AddressBalanceLedgerService).listHistory(address, c.req.valid("query")) }, 200);
});
