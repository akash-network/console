import { container } from "tsyringe";

import {
  ListAddressBalancesResponseSchema,
  ListAddressDelegationsResponseSchema,
  ListAddressUnbondingsResponseSchema
} from "@src/http-schemas/address-holdings.schema";
import { ListAddressTransactionsParamsSchema } from "@src/http-schemas/address-transactions.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { AddressHoldingsService } from "@src/services/address-holdings/address-holdings.service";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

export const addressHoldingsRouter = new OpenApiHonoHandler();

const listAddressBalancesRoute = createRoute({
  method: "get",
  path: "/v1/addresses/{address}/balances",
  operationId: "listAddressBalances",
  summary: "List the balances an address holds",
  tags: ["Addresses"],
  request: { params: ListAddressTransactionsParamsSchema },
  responses: {
    200: {
      description: "The address's balance in each denom, empty for an address that holds nothing",
      content: { "application/json": { schema: ListAddressBalancesResponseSchema } }
    }
  }
});

addressHoldingsRouter.openapi(listAddressBalancesRoute, async function routeListAddressBalances(c) {
  const { address } = c.req.valid("param");
  return c.json({ data: { balances: await container.resolve(AddressHoldingsService).listBalances(address) } }, 200);
});

const listAddressDelegationsRoute = createRoute({
  method: "get",
  path: "/v1/addresses/{address}/delegations",
  operationId: "listAddressDelegations",
  summary: "List the stake an address delegates",
  tags: ["Addresses", "Validators"],
  request: { params: ListAddressTransactionsParamsSchema },
  responses: {
    200: {
      description: "The address's delegations, empty for an address that delegates nothing",
      content: { "application/json": { schema: ListAddressDelegationsResponseSchema } }
    }
  }
});

addressHoldingsRouter.openapi(listAddressDelegationsRoute, async function routeListAddressDelegations(c) {
  const { address } = c.req.valid("param");
  return c.json({ data: { delegations: await container.resolve(AddressHoldingsService).listDelegations(address) } }, 200);
});

const listAddressUnbondingsRoute = createRoute({
  method: "get",
  path: "/v1/addresses/{address}/unbondings",
  operationId: "listAddressUnbondings",
  summary: "List the stake an address is unbonding",
  tags: ["Addresses", "Validators"],
  request: { params: ListAddressTransactionsParamsSchema },
  responses: {
    200: {
      description: "The address's unbonding entries, empty for an address that unbonds nothing",
      content: { "application/json": { schema: ListAddressUnbondingsResponseSchema } }
    }
  }
});

addressHoldingsRouter.openapi(listAddressUnbondingsRoute, async function routeListAddressUnbondings(c) {
  const { address } = c.req.valid("param");
  return c.json({ data: { unbondings: await container.resolve(AddressHoldingsService).listUnbondings(address) } }, 200);
});
