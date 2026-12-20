import { z } from "@hono/zod-openapi";

import { BlockTransactionSchema, MessageWithAmountSchema } from "@src/http-schemas/blocks.schema";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

export const ListTransactionsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional().default(DEFAULT_LIMIT).openapi({
    description: "Number of most recent transactions to return",
    example: DEFAULT_LIMIT,
    default: DEFAULT_LIMIT,
    maximum: MAX_LIMIT
  })
});

export const TransactionSummarySchema = BlockTransactionSchema.extend({
  height: z.number(),
  datetime: z.string(),
  codespace: z.string().nullable()
});

export const ListTransactionsResponseSchema = z.object({
  data: z.array(TransactionSummarySchema)
});

export const GetTransactionParamsSchema = z.object({
  hash: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, "Invalid transaction hash")
    .openapi({ description: "Transaction hash in hex", example: "A91A0B6726FAF992ADA1C1C78CC49E0DB1449CB71CEFE467592B846D5692A8AC" })
});

export const TransactionSignerSchema = z.object({
  address: z.string().nullable(),
  sequence: z.string(),
  multisig: z
    .object({ threshold: z.number(), members: z.array(z.string()) })
    .optional()
    .openapi({ description: "Set for a multisig signer: how many of its member accounts must sign" })
});

export const TransactionDetailMessageSchema = MessageWithAmountSchema.extend({
  data: z.unknown().openapi({
    description:
      "The message in proto JSON form, or as stored (camelCase fields, enums as numbers) when the installed chain types cannot express it; null when the indexer cannot decode the message, or does not store its body and no node serves its block"
  }),
  relatedDeployment: z.object({ owner: z.string(), dseq: z.string() }).nullable().openapi({ description: "The deployment an Akash message is about" })
});

export const TransactionEventSchema = z.object({
  index: z.number().openapi({ description: "The event's position in the transaction's raw event list" }),
  type: z.string(),
  msgIndex: z.number().nullable().openapi({ description: "The message the event belongs to, when the node tags it" }),
  attributes: z
    .array(z.tuple([z.string(), z.string()]))
    .openapi({ description: "Key and value pairs in the chain's order, repeated keys kept; an elided IBC client header is an empty value" })
});

export const GetTransactionResponseSchema = z.object({
  data: TransactionSummarySchema.extend({
    feePayer: z.string().nullable(),
    feeGranter: z.string().nullable(),
    timeoutHeight: z.string().nullable().openapi({ description: "The block after which the transaction could no longer be included; null when unset" }),
    signers: z.array(TransactionSignerSchema),
    messages: z.array(TransactionDetailMessageSchema),
    events: z.array(TransactionEventSchema).openapi({ description: "The transaction's ABCI events; empty until the events module has indexed its block" })
  })
});

export type TransactionSummary = z.infer<typeof TransactionSummarySchema>;
export type TransactionDetail = z.infer<typeof GetTransactionResponseSchema>["data"];
