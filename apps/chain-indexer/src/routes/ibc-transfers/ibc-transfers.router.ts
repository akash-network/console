import { container } from "tsyringe";

import {
  ListIbcRelayersQuerySchema,
  ListIbcRelayersResponseSchema,
  ListIbcTransferDaysQuerySchema,
  ListIbcTransferDaysResponseSchema,
  ListIbcTransfersQuerySchema,
  ListIbcTransfersResponseSchema
} from "@src/http-schemas/ibc-transfers.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { IbcTransfersService } from "@src/services/ibc-transfers/ibc-transfers.service";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

export const ibcTransfersRouter = new OpenApiHonoHandler();

const listIbcTransfersRoute = createRoute({
  method: "get",
  path: "/v1/ibc-transfers",
  operationId: "listIbcTransfers",
  summary: "List the token transfers with other chains",
  tags: ["IBC"],
  request: {
    query: ListIbcTransfersQuerySchema
  },
  responses: {
    200: {
      description: "A page of transfers with how each ended",
      content: {
        "application/json": {
          schema: ListIbcTransfersResponseSchema
        }
      }
    }
  }
});

ibcTransfersRouter.openapi(listIbcTransfersRoute, async function routeListIbcTransfers(c) {
  return c.json(await container.resolve(IbcTransfersService).list(c.req.valid("query")), 200);
});

const listIbcTransferDaysRoute = createRoute({
  method: "get",
  path: "/v1/ibc-transfer-days",
  operationId: "listIbcTransferDays",
  summary: "List how many token transfers with other chains started each day",
  tags: ["IBC"],
  request: {
    query: ListIbcTransferDaysQuerySchema
  },
  responses: {
    200: {
      description: "The transfers of every channel together, or of one",
      content: {
        "application/json": {
          schema: ListIbcTransferDaysResponseSchema
        }
      }
    }
  }
});

ibcTransfersRouter.openapi(listIbcTransferDaysRoute, async function routeListIbcTransferDays(c) {
  return c.json({ data: await container.resolve(IbcTransfersService).listDays(c.req.valid("query")) }, 200);
});

const listIbcRelayersRoute = createRoute({
  method: "get",
  path: "/v1/ibc-relayers",
  operationId: "listIbcRelayers",
  summary: "List the accounts that carry the token transfers between Akash and other chains",
  tags: ["IBC"],
  request: {
    query: ListIbcRelayersQuerySchema
  },
  responses: {
    200: {
      description: "The accounts on Akash alone, since a relayer uses another one on each chain",
      content: {
        "application/json": {
          schema: ListIbcRelayersResponseSchema
        }
      }
    }
  }
});

ibcTransfersRouter.openapi(listIbcRelayersRoute, async function routeListIbcRelayers(c) {
  return c.json({ data: await container.resolve(IbcTransfersService).listRelayers(c.req.valid("query")) }, 200);
});
