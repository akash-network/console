import { z } from "@hono/zod-openapi";

import { CoinSchema, TransactionMessageSchema } from "@src/http-schemas/blocks.schema";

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

export const MessageWithAmountSchema = TransactionMessageSchema.extend({
  amount: CoinSchema.nullable().openapi({
    description: "The uakt a transfer, delegation or governance deposit moves, or the coin a successful deployment deposit adds; null for any other message"
  })
});

export const TransactionSummarySchema = z.object({
  height: z.number(),
  index: z.number(),
  datetime: z.string(),
  hash: z.string(),
  code: z.number().openapi({ description: "0 when the transaction succeeded" }),
  codespace: z.string().nullable(),
  error: z.string().nullable().openapi({ description: "The chain's log for a failed transaction" }),
  gasUsed: z.number(),
  gasWanted: z.number(),
  fee: z.array(CoinSchema),
  memo: z.string().nullable(),
  messages: z.array(MessageWithAmountSchema)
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
  data: z.unknown().openapi({ description: "The message in proto JSON form; null for a message type the indexer does not decode" }),
  relatedDeployment: z
    .object({ owner: z.string(), dseq: z.string() })
    .nullable()
    .openapi({ description: "The deployment an Akash message is about" })
});

export const GetTransactionResponseSchema = z.object({
  data: TransactionSummarySchema.extend({
    feePayer: z.string().nullable(),
    feeGranter: z.string().nullable(),
    signers: z.array(TransactionSignerSchema),
    messages: z.array(TransactionDetailMessageSchema)
  })
});

export type TransactionSummary = z.infer<typeof TransactionSummarySchema>;
export type TransactionDetail = z.infer<typeof GetTransactionResponseSchema>["data"];
