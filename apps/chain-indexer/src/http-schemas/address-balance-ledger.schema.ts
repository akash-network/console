import { z } from "@hono/zod-openapi";

import { balanceChangeReason } from "@src/db/schema";
import { WindowTimeSchema } from "@src/http-schemas/window-time.schema";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 1000;

export const DEFAULT_BALANCE_SUMMARY_DAYS = 30;

/** Bounds the ledger rows one summary adds up, so it answers within the api role's 9 s statement timeout. */
export const MAX_BALANCE_SUMMARY_DAYS = 366;

export const DENOM_PATTERN = /^[a-zA-Z][a-zA-Z0-9/:._-]{2,127}$/;

const DenomSchema = z.string().regex(DENOM_PATTERN, "Invalid denom").openapi({ description: "Only this denom", example: "uakt" });

const WindowStartSchema = WindowTimeSchema.openapi({ description: "Block time the window starts at, inclusive", example: "2026-11-01T00:00:00.000Z" });
const WindowEndSchema = WindowTimeSchema.openapi({ description: "Block time the window ends at, exclusive", example: "2026-12-01T00:00:00.000Z" });

export const BalanceChangeReasonSchema = z.enum(balanceChangeReason.enumValues).openapi({
  description: "Why the balance moved: `transfer`, `fee`, `reward`, `commission`, `staking`, `escrow` and so on, as the ledger classified it"
});

export const ListAddressBalanceHistoryQuerySchema = z.object({
  denom: DenomSchema.optional(),
  from: WindowStartSchema.optional(),
  to: WindowEndSchema.optional(),
  reason: BalanceChangeReasonSchema.optional().openapi({ description: "Only the changes with this reason" }),
  direction: z.enum(["in", "out"]).optional().openapi({ description: "Only the changes that added to the balance, or only those that took from it" }),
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
    nextCursor: z.string().nullable().openapi({
      description:
        "Pass as `before` to read older changes; null once no older change follows. A page filtered by `reason` or `direction` can hold fewer changes than asked for, or none, and still have one"
    })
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

const DEFAULT_BALANCE_DAYS = 365;
const MAX_BALANCE_DAYS = 10_000;

export const ListAddressBalanceDaysQuerySchema = z.object({
  denom: DenomSchema.optional().default("uakt").openapi({ description: "The token to follow", example: "uakt", default: "uakt" }),
  days: z.coerce.number().int().min(1).max(MAX_BALANCE_DAYS).optional().default(DEFAULT_BALANCE_DAYS).openapi({
    description: "How many days back to go; a long period is thinned out to at most 366 points",
    example: DEFAULT_BALANCE_DAYS,
    default: DEFAULT_BALANCE_DAYS
  })
});

export const ListAddressBalanceDaysResponseSchema = z.object({
  data: z.object({
    denom: z.string(),
    points: z
      .array(z.object({ day: z.string(), balance: z.string() }))
      .openapi({ description: "The balance each day ended with, oldest first and from the day of the first change on; the last one is the balance now" })
  })
});

export type ListAddressBalanceDaysQuery = z.infer<typeof ListAddressBalanceDaysQuerySchema>;
export type AddressBalanceDays = z.infer<typeof ListAddressBalanceDaysResponseSchema>["data"];
export type ListAddressBalanceHistoryQuery = z.infer<typeof ListAddressBalanceHistoryQuerySchema>;
export type GetAddressBalanceSummaryQuery = z.infer<typeof GetAddressBalanceSummaryQuerySchema>;
export type AddressBalanceChange = z.infer<typeof AddressBalanceChangeSchema>;
export type BalanceSummaryTotal = z.infer<typeof BalanceSummaryTotalSchema>;
export type ListAddressBalanceHistoryResponse = z.infer<typeof ListAddressBalanceHistoryResponseSchema>;
export type GetAddressBalanceSummaryResponse = z.infer<typeof GetAddressBalanceSummaryResponseSchema>;
