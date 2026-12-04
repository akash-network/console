import { container } from "tsyringe";

import { SignedTransactionController } from "@src/controllers/signed-transaction/signed-transaction.controller";
import { TxController } from "@src/controllers/tx/tx.controller";
import {
  FindUnrecordedTransactionsRequestInputSchema,
  FindUnrecordedTransactionsResponseOutputSchema,
  SignAndBroadcastDerivedRequestInputSchema,
  SignAndBroadcastFundingRequestInputSchema,
  SignAndBroadcastResponseOutputSchema
} from "@src/http-schemas/tx.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

export const txRouter = new OpenApiHonoHandler();

const fundingRoute = createRoute({
  method: "post",
  path: "/v1/tx/funding",
  summary: "Signs and broadcasts a transaction with the funding wallet",
  tags: ["Tx"],
  request: {
    body: {
      content: {
        "application/json": {
          schema: SignAndBroadcastFundingRequestInputSchema
        }
      }
    }
  },
  responses: {
    200: {
      description: "Returns the broadcasted transaction",
      content: {
        "application/json": {
          schema: SignAndBroadcastResponseOutputSchema
        }
      }
    }
  }
});

txRouter.openapi(fundingRoute, async c => {
  const payload = await container.resolve(TxController).signWithFundingWallet(c.req.valid("json"));
  return c.json(payload, 200);
});

const derivedRoute = createRoute({
  method: "post",
  path: "/v1/tx/derived",
  summary: "Signs and broadcasts a transaction with a derived wallet",
  tags: ["Tx"],
  request: {
    body: {
      content: {
        "application/json": {
          schema: SignAndBroadcastDerivedRequestInputSchema
        }
      }
    }
  },
  responses: {
    200: {
      description: "Returns the broadcasted transaction",
      content: {
        "application/json": {
          schema: SignAndBroadcastResponseOutputSchema
        }
      }
    }
  }
});

txRouter.openapi(derivedRoute, async c => {
  const payload = await container.resolve(TxController).signWithDerivedWallet(c.req.valid("json"));
  return c.json(payload, 200);
});

const unrecordedRoute = createRoute({
  method: "post",
  path: "/v1/tx/unrecorded",
  summary: "Answers which of the given transactions this signer has no record of signing",
  tags: ["Tx"],
  request: {
    body: { required: true, content: { "application/json": { schema: FindUnrecordedTransactionsRequestInputSchema } } }
  },
  responses: {
    200: {
      description: "Returns the hashes this signer did not sign, or signed longer ago than it remembers",
      content: { "application/json": { schema: FindUnrecordedTransactionsResponseOutputSchema } }
    }
  }
});

txRouter.openapi(unrecordedRoute, async c => {
  return c.json(await container.resolve(SignedTransactionController).findUnrecorded(c.req.valid("json")), 200);
});
