import { container } from "tsyringe";

import {
  ListMessageTypesQuerySchema,
  ListMessageTypesResponseSchema,
  ListTransactionDaysQuerySchema,
  ListTransactionDaysResponseSchema
} from "@src/http-schemas/transaction-stats.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";
import { TransactionStatsService } from "@src/services/transaction-stats/transaction-stats.service";

export const transactionStatsRouter = new OpenApiHonoHandler();

const listTransactionDaysRoute = createRoute({
  method: "get",
  path: "/v1/transaction-days",
  operationId: "listTransactionDays",
  summary: "List the transactions, failures, gas and fees per day",
  tags: ["Transactions"],
  request: {
    query: ListTransactionDaysQuerySchema
  },
  responses: {
    200: {
      description: "The closed UTC days, oldest first",
      content: {
        "application/json": {
          schema: ListTransactionDaysResponseSchema
        }
      }
    }
  }
});

transactionStatsRouter.openapi(listTransactionDaysRoute, async function routeListTransactionDays(c) {
  return c.json({ data: await container.resolve(TransactionStatsService).listDays(c.req.valid("query").days) }, 200);
});

const listMessageTypesRoute = createRoute({
  method: "get",
  path: "/v1/message-types",
  operationId: "listMessageTypes",
  summary: "List the message types by how many transactions held one",
  tags: ["Transactions"],
  request: {
    query: ListMessageTypesQuerySchema
  },
  responses: {
    200: {
      description: "Every message type seen on a closed day, the most used of late first",
      content: {
        "application/json": {
          schema: ListMessageTypesResponseSchema
        }
      }
    }
  }
});

transactionStatsRouter.openapi(listMessageTypesRoute, async function routeListMessageTypes(c) {
  return c.json({ data: await container.resolve(TransactionStatsService).listMessageTypes(c.req.valid("query").days) }, 200);
});
