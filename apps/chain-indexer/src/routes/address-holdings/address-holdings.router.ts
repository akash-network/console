import createError from "http-errors";
import { container } from "tsyringe";

import {
  ListAddressBalancesResponseSchema,
  ListAddressDelegationsResponseSchema,
  ListAddressHoldingsParamsSchema,
  ListAddressHoldingsResponseSchema,
  ListAddressUnbondingsResponseSchema
} from "@src/http-schemas/address-holdings.schema";
import { ListAddressTransactionsParamsSchema } from "@src/http-schemas/address-transactions.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { AddressHoldingsService } from "@src/services/address-holdings/address-holdings.service";
import { ChainHoldingsService } from "@src/services/chain-holdings/chain-holdings.service";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

export const addressHoldingsRouter = new OpenApiHonoHandler();

const listAddressHoldingsRoute = createRoute({
  method: "get",
  path: "/v1/addresses/{address}/holdings",
  operationId: "listAddressHoldings",
  summary: "List everything an address holds at one block",
  tags: ["Addresses"],
  request: { params: ListAddressHoldingsParamsSchema },
  responses: {
    200: {
      description: "The address's tokens, stake, unbonding stake and vesting schedule, empty for an address the chain never saw",
      content: { "application/json": { schema: ListAddressHoldingsResponseSchema } }
    },
    404: { description: "No block is indexed yet" }
  }
});

addressHoldingsRouter.openapi(listAddressHoldingsRoute, async function routeListAddressHoldings(c) {
  const holdings = await container.resolve(ChainHoldingsService).read(c.req.valid("param").address);
  if (!holdings) {
    throw createError(404, "No block is indexed yet");
  }
  return c.json({ data: holdings }, 200);
});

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
