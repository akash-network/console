import { z } from "@hono/zod-openapi";

import { BlockTransactionSchema } from "@src/http-schemas/blocks.schema";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

/** An offset walks the address's index row by row from its newest transaction, so deeper pages go through `before`. */
export const MAX_ADDRESS_TRANSACTIONS_SKIP = 10_000;

/** Bech32 account addresses on Akash: 38 characters for 20-byte keys, 58 for 32-byte module accounts. */
const AKASH_ADDRESS_PATTERN = /^akash1[02-9ac-hj-np-z]{38,58}$/;

export const ListAddressTransactionsParamsSchema = z.object({
  address: z.string().regex(AKASH_ADDRESS_PATTERN, "Invalid akash address").openapi({
    description: "Account address",
    example: "akash1xvavd9cad6cxk4k3ac8jwsahfwp4xlwe2s08nv"
  })
});

export const ListAddressTransactionsQuerySchema = z.object({
  skip: z.coerce.number().int().min(0).max(MAX_ADDRESS_TRANSACTIONS_SKIP).optional().default(0).openapi({
    description: "Transactions to skip, newest first, counted from `before` when it is set; page deeper with `before`",
    example: 0,
    default: 0,
    maximum: MAX_ADDRESS_TRANSACTIONS_SKIP
  }),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional().default(DEFAULT_LIMIT).openapi({
    description: "Transactions to return",
    example: DEFAULT_LIMIT,
    default: DEFAULT_LIMIT,
    maximum: MAX_LIMIT
  }),
  before: z
    .string()
    .regex(/^\d{1,15}-\d{1,9}$/, "Invalid cursor")
    .optional()
    .openapi({ description: "The `nextCursor` of the previous page: lists the transactions older than it", example: "1234567-0" })
});

export const AccountTxRoleSchema = z.enum(["signer", "sender", "receiver"]);

export const AddressTransactionSchema = BlockTransactionSchema.omit({ index: true }).extend({
  height: z.number(),
  datetime: z.string(),
  roles: z.array(AccountTxRoleSchema).openapi({ description: "How the address took part: it signed the transaction, or sent or received coins in it" })
});

export const ListAddressTransactionsResponseSchema = z.object({
  data: z.object({
    hasMore: z.boolean().openapi({ description: "Whether older transactions follow this page" }),
    nextCursor: z.string().nullable().openapi({ description: "Pass as `before` to read the next page; null once no older transaction follows" }),
    transactions: z.array(AddressTransactionSchema)
  })
});

export const GetAddressFirstTransactionResponseSchema = z.object({
  data: z.object({
    height: z.number().openapi({ description: "The block of the first transaction the address signed or moved coins in" })
  })
});

export type ListAddressTransactionsQuery = z.infer<typeof ListAddressTransactionsQuerySchema>;
export type AddressTransaction = z.infer<typeof AddressTransactionSchema>;
export type ListAddressTransactionsResponse = z.infer<typeof ListAddressTransactionsResponseSchema>;
