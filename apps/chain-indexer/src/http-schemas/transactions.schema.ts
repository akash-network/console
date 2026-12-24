import { z } from "@hono/zod-openapi";

import { BlockTransactionSchema, MessageWithAmountSchema } from "@src/http-schemas/blocks.schema";
import { WindowTimeSchema } from "@src/http-schemas/window-time.schema";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_TYPE_FILTER_LENGTH = 2_000;

export const ListTransactionsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional().default(DEFAULT_LIMIT).openapi({
    description: "Number of transactions to return",
    example: DEFAULT_LIMIT,
    default: DEFAULT_LIMIT,
    maximum: MAX_LIMIT
  }),
  before: z
    .string()
    .regex(/^\d{1,15}-\d{1,9}$/, "Invalid cursor")
    .optional()
    .openapi({ description: "The `nextCursor` of the previous page: lists the transactions that follow it", example: "1234567-0" }),
  type: z
    .string()
    .max(MAX_TYPE_FILTER_LENGTH)
    .regex(/^[\w./]+(,[\w./]+)*$/, "Invalid message type")
    .optional()
    .openapi({
      description: "Only transactions with a message of this type: a type URL, or a message name for every version of it. Separate several with commas",
      example: "MsgCreateDeployment,/cosmos.bank.v1beta1.MsgSend"
    }),
  result: z.enum(["success", "failed"]).optional().openapi({ description: "Only transactions that succeeded, or only those that failed" }),
  from: WindowTimeSchema.optional().openapi({ description: "Block time the window starts at, inclusive", example: "2026-11-01T00:00:00.000Z" }),
  to: WindowTimeSchema.optional().openapi({ description: "Block time the window ends at, exclusive", example: "2026-12-01T00:00:00.000Z" })
});

export const TransactionSummarySchema = BlockTransactionSchema.extend({
  height: z.number(),
  datetime: z.string(),
  codespace: z.string().nullable()
});

export const ListTransactionsResponseSchema = z.object({
  data: z.array(TransactionSummarySchema),
  nextCursor: z.string().nullable().openapi({
    description:
      "Pass as `before` to read the next page; null once no older transaction follows. A page filtered by both `type` and `result` can hold fewer transactions than asked for, or none, and still have one"
  })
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
      "The message in proto JSON form, or as stored (camelCase fields, enums as numbers) when the installed chain types cannot express it; null when the indexer cannot decode the message, or does not store its body and no node serves its block. A message wrapped in it, such as what a `MsgExec` runs, carries what its bytes say as `decoded`"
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

export type ListTransactionsQuery = z.infer<typeof ListTransactionsQuerySchema>;
export type TransactionPage = z.infer<typeof ListTransactionsResponseSchema>;
export type TransactionSummary = z.infer<typeof TransactionSummarySchema>;
export type TransactionDetail = z.infer<typeof GetTransactionResponseSchema>["data"];
