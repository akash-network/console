import { container } from "tsyringe";

import { ListMessagesQuerySchema, ListMessagesResponseSchema } from "@src/http-schemas/messages.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { MessageQueryService } from "@src/services/message-query/message-query.service";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

export const messagesRouter = new OpenApiHonoHandler();

const listMessagesRoute = createRoute({
  method: "get",
  path: "/v1/messages",
  operationId: "listMessages",
  summary: "List the messages of one type that succeeded in a range of blocks",
  tags: ["Transactions"],
  request: {
    query: ListMessagesQuerySchema
  },
  responses: {
    200: {
      description: "A page of the messages, in chain order",
      content: {
        "application/json": {
          schema: ListMessagesResponseSchema
        }
      }
    }
  }
});

messagesRouter.openapi(listMessagesRoute, async function routeListMessages(c) {
  return c.json({ data: await container.resolve(MessageQueryService).listByType(c.req.valid("query")) }, 200);
});
