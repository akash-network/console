import { z } from "@hono/zod-openapi";

import { balanceChangeReason } from "@src/db/schema";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export const DEFAULT_BALANCE_SUMMARY_DAYS = 30;

/** Bounds the ledger rows one summary adds up, so it answers within the api role's 9 s statement timeout. */
export const MAX_BALANCE_SUMMARY_DAYS = 366;

const DenomSchema = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9/:._-]{2,127}$/, "Invalid denom")
  .openapi({ description: "Only this denom", example: "uakt" });

/** Postgres has no year zero, so a time before this would fail its timestamptz cast instead of being refused as a bad request. */
const EARLIEST_WINDOW_TIME = Date.UTC(1970, 0, 1);

const WindowTimeSchema = z.iso.datetime({ offset: true }).refine(value => Date.parse(value) >= EARLIEST_WINDOW_TIME, "Must not be before 1970-01-01T00:00:00Z");
const WindowStartSchema = WindowTimeSchema.openapi({ description: "Block time the window starts at, inclusive", example: "2026-11-01T00:00:00.000Z" });
const WindowEndSchema = WindowTimeSchema.openapi({ description: "Block time the window ends at, exclusive", example: "2026-12-01T00:00:00.000Z" });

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

export const GetAddressBalanceSummaryQuerySchema = z.object({
  from: WindowStartSchema.optional().openapi({
    description: `Block time the window starts at, inclusive; defaults to ${DEFAULT_BALANCE_SUMMARY_DAYS} days before \`to\``
  }),
  to: WindowEndSchema.optional().openapi({ description: "Block time the window ends at, exclusive; defaults to now" })
});

export const BalanceSummaryTotalSchema = z.object({
  reason: BalanceChangeReasonSchema,
  denom: z.string(),
  received: z.string().openapi({ description: "What the changes of this reason added to the balance" }),
  sent: z.string().openapi({ description: "What the changes of this reason took from the balance, as a positive amount" }),
  net: z.string().openapi({ description: "Received less sent" }),
  count: z.number().openapi({ description: "How many changes the totals add up" })
});

export const GetAddressBalanceSummaryResponseSchema = z.object({
  data: z.object({
    from: z.string(),
    to: z.string(),
    totals: z.array(BalanceSummaryTotalSchema).openapi({ description: "One entry per reason and denom the address's balance moved for in the window" })
  })
});

export type ListAddressBalanceHistoryQuery = z.infer<typeof ListAddressBalanceHistoryQuerySchema>;
export type GetAddressBalanceSummaryQuery = z.infer<typeof GetAddressBalanceSummaryQuerySchema>;
export type AddressBalanceChange = z.infer<typeof AddressBalanceChangeSchema>;
export type BalanceSummaryTotal = z.infer<typeof BalanceSummaryTotalSchema>;
export type ListAddressBalanceHistoryResponse = z.infer<typeof ListAddressBalanceHistoryResponseSchema>;
export type GetAddressBalanceSummaryResponse = z.infer<typeof GetAddressBalanceSummaryResponseSchema>;
