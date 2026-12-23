import createError from "http-errors";
import { container } from "tsyringe";

import { GetAccountDistributionResponseSchema, ListAccountsQuerySchema, ListAccountsResponseSchema } from "@src/http-schemas/accounts.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { AccountRanksService } from "@src/services/account-ranks/account-ranks.service";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

const NOT_RANKED_YET = "The accounts are not ranked yet";

export const accountsRouter = new OpenApiHonoHandler();

const listAccountsRoute = createRoute({
  method: "get",
  path: "/v1/accounts",
  operationId: "listAccounts",
  summary: "List the accounts that hold the most AKT, staked and unbonding AKT included",
  tags: ["Accounts"],
  request: {
    query: ListAccountsQuerySchema
  },
  responses: {
    200: {
      description:
        "Up to 10,000 accounts, largest first, as last ranked by the jobs role. The two staking pools are left out, since their AKT is counted with its delegators, and so are unclaimed rewards",
      content: {
        "application/json": {
          schema: ListAccountsResponseSchema
        }
      }
    },
    404: {
      description: "The jobs role has not ranked the accounts yet"
    }
  }
});

accountsRouter.openapi(listAccountsRoute, async function routeListAccounts(c) {
  const accounts = await container.resolve(AccountRanksService).list(c.req.valid("query"));
  if (!accounts) {
    throw createError(404, NOT_RANKED_YET);
  }
  return c.json({ data: accounts }, 200);
});

const getAccountDistributionRoute = createRoute({
  method: "get",
  path: "/v1/account-distribution",
  // eslint-disable-next-line akash/operation-id-format
  operationId: "getAccountDistribution",
  summary: "Get how the AKT is spread over the accounts, by size of holding and among the largest",
  tags: ["Accounts"],
  responses: {
    200: {
      description: "Every account that holds AKT, counted as in the list of accounts",
      content: {
        "application/json": {
          schema: GetAccountDistributionResponseSchema
        }
      }
    },
    404: {
      description: "The jobs role has not ranked the accounts yet"
    }
  }
});

accountsRouter.openapi(getAccountDistributionRoute, async function routeGetAccountDistribution(c) {
  const distribution = await container.resolve(AccountRanksService).getDistribution();
  if (!distribution) {
    throw createError(404, NOT_RANKED_YET);
  }
  return c.json({ data: distribution }, 200);
});
