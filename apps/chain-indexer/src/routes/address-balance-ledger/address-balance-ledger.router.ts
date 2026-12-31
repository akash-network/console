import { container } from "tsyringe";

import {
  GetAddressBalanceSummaryQuerySchema,
  GetAddressBalanceSummaryResponseSchema,
  ListAddressBalanceDaysQuerySchema,
  ListAddressBalanceDaysResponseSchema,
  ListAddressBalanceHistoryQuerySchema,
  ListAddressBalanceHistoryResponseSchema
} from "@src/http-schemas/address-balance-ledger.schema";
import { ListAddressTransactionsParamsSchema } from "@src/http-schemas/address-transactions.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { AddressBalanceDaysService } from "@src/services/address-balance-days/address-balance-days.service";
import { AddressBalanceLedgerService, resolveBalanceSummaryWindow } from "@src/services/address-balance-ledger/address-balance-ledger.service";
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

const listAddressBalanceDaysRoute = createRoute({
  method: "get",
  path: "/v1/addresses/{address}/balance-days",
  operationId: "listAddressBalanceDays",
  summary: "List the balance an address ended each day with",
  tags: ["Addresses"],
  request: {
    params: ListAddressTransactionsParamsSchema,
    query: ListAddressBalanceDaysQuerySchema
  },
  responses: {
    200: {
      description: "The address's balance of one token over time, without its stake; empty for a token it never held",
      content: { "application/json": { schema: ListAddressBalanceDaysResponseSchema } }
    }
  }
});

addressBalanceLedgerRouter.openapi(listAddressBalanceDaysRoute, async function routeListAddressBalanceDays(c) {
  const { address } = c.req.valid("param");
  return c.json({ data: await container.resolve(AddressBalanceDaysService).list(address, c.req.valid("query")) }, 200);
});

const getAddressBalanceSummaryRoute = createRoute({
  method: "get",
  path: "/v1/addresses/{address}/balance-summary",
  // eslint-disable-next-line akash/operation-id-format
  operationId: "getAddressBalanceSummary",
  summary: "Total an address's balance changes per reason and denom over a window",
  tags: ["Addresses"],
  request: {
    params: ListAddressTransactionsParamsSchema,
    query: GetAddressBalanceSummaryQuerySchema
  },
  responses: {
    200: {
      description: "What the address received and sent for each reason and denom in the window",
      content: { "application/json": { schema: GetAddressBalanceSummaryResponseSchema } }
    },
    400: {
      description: "The window ends before it starts or spans more than 366 days"
    }
  }
});

addressBalanceLedgerRouter.openapi(getAddressBalanceSummaryRoute, async function routeGetAddressBalanceSummary(c) {
  const { address } = c.req.valid("param");
  const window = resolveBalanceSummaryWindow(c.req.valid("query"), new Date());
  return c.json({ data: await container.resolve(AddressBalanceLedgerService).summarize(address, window) }, 200);
});
