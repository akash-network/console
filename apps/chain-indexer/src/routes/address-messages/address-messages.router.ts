import { container } from "tsyringe";

import { ListAddressMessagesQuerySchema, ListAddressMessagesResponseSchema } from "@src/http-schemas/address-messages.schema";
import { ListAddressTransactionsParamsSchema } from "@src/http-schemas/address-transactions.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { AddressMessagesService } from "@src/services/address-messages/address-messages.service";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

export const addressMessagesRouter = new OpenApiHonoHandler();

const listAddressMessagesRoute = createRoute({
  method: "get",
  path: "/v1/addresses/{address}/messages",
  operationId: "listAddressMessages",
  summary: "List the messages of the transactions an address signed or moved coins in",
  tags: ["Addresses", "Transactions"],
  request: {
    params: ListAddressTransactionsParamsSchema,
    query: ListAddressMessagesQuerySchema
  },
  responses: {
    200: {
      description: "A page of the messages, newest first, and the cursor of the next page",
      content: {
        "application/json": {
          schema: ListAddressMessagesResponseSchema
        }
      }
    }
  }
});

addressMessagesRouter.openapi(listAddressMessagesRoute, async function routeListAddressMessages(c) {
  const { address } = c.req.valid("param");
  return c.json({ data: await container.resolve(AddressMessagesService).list(address, c.req.valid("query")) }, 200);
});
