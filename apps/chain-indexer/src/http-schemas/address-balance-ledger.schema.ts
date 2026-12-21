import { z } from "@hono/zod-openapi";

import { balanceChangeReason } from "@src/db/schema";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

const DenomSchema = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9/:._-]{2,127}$/, "Invalid denom")
  .openapi({ description: "Only this denom", example: "uakt" });

const WindowStartSchema = z.iso
  .datetime({ offset: true })
  .openapi({ description: "Block time the window starts at, inclusive", example: "2026-11-01T00:00:00.000Z" });
const WindowEndSchema = z.iso
  .datetime({ offset: true })
  .openapi({ description: "Block time the window ends at, exclusive", example: "2026-12-01T00:00:00.000Z" });

export const BalanceChangeReasonSchema = z.enum(balanceChangeReason.enumValues).openapi({
  description: "Why the balance moved: `transfer`, `fee`, `reward`, `commission`, `staking`, `escrow` and so on, as the ledger classified it"
});

export const ListAddressBalanceHistoryQuerySchema = z.object({
  denom: DenomSchema.optional(),
  from: WindowStartSchema.optional(),
  to: WindowEndSchema.optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional().default(DEFAULT_LIMIT).openapi({
    description: "Balance changes to return",
    example: DEFAULT_LIMIT,
    default: DEFAULT_LIMIT,
    maximum: MAX_LIMIT
  }),
  before: z
    .string()
    .regex(/^\d{1,15}-\d{1,9}$/, "Invalid cursor")
    .optional()
    .openapi({ description: "The `nextCursor` of the previous page: lists the changes older than it", example: "1234567-42" })
});

export const AddressBalanceChangeSchema = z.object({
  height: z.number(),
  datetime: z
    .string()
    .nullable()
    .openapi({ description: "Block time of the change; null for a genesis opening balance, which sits just below the first block" }),
  txHash: z.string().nullable().openapi({ description: "The transaction that moved the balance; null for a movement of the block itself, such as a reward" }),
  denom: z.string(),
  amount: z.string().openapi({ description: "The change, negative when the balance went down" }),
  balanceAfter: z.string(),
  reason: BalanceChangeReasonSchema,
  counterparty: z.string().nullable().openapi({ description: "The account on the other side of the movement, when it has one" })
});

export const ListAddressBalanceHistoryResponseSchema = z.object({
  data: z.object({
    changes: z.array(AddressBalanceChangeSchema).openapi({ description: "The address's balance changes, newest first" }),
    nextCursor: z.string().nullable().openapi({ description: "Pass as `before` to read older changes; null once no older change follows" })
  })
});

export type ListAddressBalanceHistoryQuery = z.infer<typeof ListAddressBalanceHistoryQuerySchema>;
export type AddressBalanceChange = z.infer<typeof AddressBalanceChangeSchema>;
export type ListAddressBalanceHistoryResponse = z.infer<typeof ListAddressBalanceHistoryResponseSchema>;
