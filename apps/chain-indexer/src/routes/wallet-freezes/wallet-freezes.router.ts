import createError from "http-errors";
import { container } from "tsyringe";

import { CountOwnerWalletFreezesQuerySchema, CountOwnerWalletFreezesResponseSchema } from "@src/http-schemas/wallet-freezes.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";
import { WalletFreezesService } from "@src/services/wallet-freezes/wallet-freezes.service";

export const walletFreezesRouter = new OpenApiHonoHandler();

const getOwnerWalletFreezeCountRoute = createRoute({
  method: "get",
  path: "/v1/wallet-freezes/owner-count",
  // eslint-disable-next-line akash/operation-id-format
  operationId: "getOwnerWalletFreezeCount",
  summary: "Count the wallets frozen by a transaction between two blocks",
  tags: ["Wallet freezes"],
  request: {
    query: CountOwnerWalletFreezesQuerySchema
  },
  responses: {
    200: {
      description:
        "How many wallets a successful transaction froze in those blocks, at most 500,000 of them a request; wallets an upgrade froze are not counted",
      content: {
        "application/json": {
          schema: CountOwnerWalletFreezesResponseSchema
        }
      }
    },
    409: {
      description: "The event log does not reach the last block yet"
    }
  }
});

walletFreezesRouter.openapi(getOwnerWalletFreezeCountRoute, async function routeGetOwnerWalletFreezeCount(c) {
  const count = await container.resolve(WalletFreezesService).countFrozenByTransactions(c.req.valid("query"));
  if (count === null) {
    throw createError(409, "The event log does not reach that block yet");
  }
  return c.json({ data: { count } }, 200);
});
