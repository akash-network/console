import { container } from "tsyringe";

import { ListTransactionFailureStatsQuerySchema, ListTransactionFailureStatsResponseSchema } from "@src/http-schemas/transaction-failure-stats.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";
import { resolveFailureStatsWindow } from "@src/services/transaction-failure-stats/failure-stats-window";
import { TransactionFailureStatsService } from "@src/services/transaction-failure-stats/transaction-failure-stats.service";

export const transactionFailureStatsRouter = new OpenApiHonoHandler();

const listTransactionFailureStatsRoute = createRoute({
  method: "get",
  path: "/v1/transactions/failure-stats",
  operationId: "listTransactionFailureStats",
  summary: "Count the failed transactions in a window of block time by codespace, code and first message type",
  tags: ["Transactions"],
  request: {
    query: ListTransactionFailureStatsQuerySchema
  },
  responses: {
    200: {
      description: "The window counted and its failed transactions per codespace, code and message type, most frequent first",
      content: {
        "application/json": {
          schema: ListTransactionFailureStatsResponseSchema
        }
      }
    },
    400: {
      description: "The window ends before it starts or spans more than 31 days"
    }
  }
});

transactionFailureStatsRouter.openapi(listTransactionFailureStatsRoute, async function routeListTransactionFailureStats(c) {
  const window = resolveFailureStatsWindow(c.req.valid("query"), new Date());
  const failures = await container.resolve(TransactionFailureStatsService).count(window);
  return c.json(
    {
      data: {
        from: window.from.toISOString(),
        to: window.to.toISOString(),
        total: failures.reduce((total, failure) => total + failure.count, 0),
        failures
      }
    },
    200
  );
});
