import { z } from "@hono/zod-openapi";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

export const ListBlocksQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional().default(DEFAULT_LIMIT).openapi({
    description: "Number of blocks to return",
    example: DEFAULT_LIMIT,
    default: DEFAULT_LIMIT,
    maximum: MAX_LIMIT
  }),
  before: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional().openapi({
    description: "Return the blocks below this height; the most recent blocks when absent",
    example: 12121212
  })
});

export const ProposerSchema = z.object({
  address: z.string().openapi({ description: "Consensus (hex) address of the proposer" }),
  operatorAddress: z.string().nullable(),
  accountAddress: z.string().nullable().openapi({ description: "Account address of the validator's operator" }),
  moniker: z.string().nullable(),
  avatarUrl: z.string().nullable().openapi({ description: "Keybase picture of the validator's identity" })
});

export const BlockSummarySchema = z.object({
  height: z.number(),
  datetime: z.string(),
  hash: z.string(),
  proposer: ProposerSchema,
  transactionCount: z.number()
});

export const ListedBlockSchema = BlockSummarySchema.extend({
  totalTransactionCount: z.number().openapi({ description: "Transactions on the chain up to and including this block" })
});

export const ListBlocksResponseSchema = z.object({
  data: z.array(ListedBlockSchema)
});

export const GetBlockParamsSchema = z.object({
  height: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).openapi({ description: "Block height", example: 12121212 })
});

export const CoinSchema = z.object({
  denom: z.string(),
  amount: z.string()
});

export const TransactionMessageSchema = z.object({
  index: z.number(),
  type: z.string()
});

export const MessageWithAmountSchema = TransactionMessageSchema.extend({
  amount: CoinSchema.nullable().openapi({
    description: "The uakt a transfer, delegation or governance deposit moves, or the coin a successful deployment deposit adds; null for any other message"
  })
});

export const BlockTransactionSchema = z.object({
  index: z.number(),
  hash: z.string(),
  code: z.number().openapi({ description: "0 when the transaction succeeded" }),
  error: z.string().nullable().openapi({ description: "The chain's log for a failed transaction" }),
  gasUsed: z.number(),
  gasWanted: z.number(),
  fee: z.array(CoinSchema),
  memo: z.string().nullable(),
  messages: z.array(MessageWithAmountSchema)
});

export const GetBlockResponseSchema = z.object({
  data: BlockSummarySchema.extend({
    parentHash: z.string().nullable(),
    transactions: z.array(BlockTransactionSchema)
  })
});

export const GetBlockStatsResponseSchema = z.object({
  data: z
    .object({
      latestHeight: z.number(),
      latestDatetime: z.string(),
      blockCount: z.number(),
      transactionCount: z.number(),
      averageBlockSeconds: z.number().nullable().openapi({ description: "Null while the window holds a single block" })
    })
    .nullable()
    .openapi({ description: "Null before any block is indexed" })
});

const BlockSignerSchema = z.object({
  hexAddress: z.string().openapi({ description: "Consensus (hex) address of the validator" }),
  operatorAddress: z.string().nullable(),
  moniker: z.string().nullable(),
  avatarUrl: z.string().nullable()
});

export const GetBlockSignaturesResponseSchema = z.object({
  data: z.object({
    status: z.enum(["recorded", "pending", "not_kept"]).openapi({
      description:
        "`pending` for the newest block, whose signatures arrive with the block after it; `not_kept` for a block older than the window signatures are kept for"
    }),
    signed: z.array(BlockSignerSchema),
    votedNil: z.array(BlockSignerSchema).openapi({ description: "Validators that signed, but for no block" }),
    missed: z.array(BlockSignerSchema),
    unidentifiedMissedCount: z.number().openapi({ description: "Missing signatures that could not be tied to a validator" })
  })
});

export type BlockStats = z.infer<typeof GetBlockStatsResponseSchema>["data"];
export type BlockSigner = z.infer<typeof BlockSignerSchema>;
export type BlockSignatureList = z.infer<typeof GetBlockSignaturesResponseSchema>["data"];
export type ListBlocksQuery = z.infer<typeof ListBlocksQuerySchema>;
export type BlockSummary = z.infer<typeof BlockSummarySchema>;
export type ListedBlock = z.infer<typeof ListedBlockSchema>;
export type ListBlocksResponse = z.infer<typeof ListBlocksResponseSchema>;
export type GetBlockResponse = z.infer<typeof GetBlockResponseSchema>;
export type BlockTransaction = z.infer<typeof BlockTransactionSchema>;
