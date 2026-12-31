import createError from "http-errors";
import { container } from "tsyringe";

import {
  GetTransactionParamsSchema,
  GetTransactionResponseSchema,
  ListTransactionsQuerySchema,
  ListTransactionsResponseSchema
} from "@src/http-schemas/transactions.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";
import { TransactionQueryService } from "@src/services/transaction-query/transaction-query.service";

export const transactionsRouter = new OpenApiHonoHandler();

const listTransactionsRoute = createRoute({
  method: "get",
  path: "/v1/transactions",
  operationId: "listTransactions",
  summary: "List transactions, newest first",
  tags: ["Transactions"],
  request: {
    query: ListTransactionsQuerySchema
  },
  responses: {
    200: {
      description: "A page of the transactions that match the filters, newest block first and in block order within a block",
      content: {
        "application/json": {
          schema: ListTransactionsResponseSchema
        }
      }
    }
  }
});

transactionsRouter.openapi(listTransactionsRoute, async function routeListTransactions(c) {
  return c.json(await container.resolve(TransactionQueryService).list(c.req.valid("query")), 200);
});

const getTransactionRoute = createRoute({
  method: "get",
  path: "/v1/transactions/{hash}",
  operationId: "getTransaction",
  summary: "Get a transaction with its signers and messages",
  tags: ["Transactions"],
  request: {
    params: GetTransactionParamsSchema
  },
  responses: {
    200: {
      description: "The transaction with that hash, its signers and its decoded messages",
      content: {
        "application/json": {
          schema: GetTransactionResponseSchema
        }
      }
    },
    404: {
      description: "No indexed transaction has that hash"
    }
  }
});

transactionsRouter.openapi(getTransactionRoute, async function routeGetTransaction(c) {
  const { hash } = c.req.valid("param");
  const transaction = await container.resolve(TransactionQueryService).getByHash(hash);
  if (!transaction) {
    throw createError(404, "Transaction not found");
  }
  return c.json({ data: transaction }, 200);
});
