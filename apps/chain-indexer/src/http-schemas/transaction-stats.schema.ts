import { z } from "@hono/zod-openapi";

import { CoinSchema } from "@src/http-schemas/blocks.schema";

const DEFAULT_HISTORY_DAYS = 365;
const DEFAULT_RECENT_DAYS = 30;
const MAX_DAYS = 10_000;

export const ListTransactionDaysQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(MAX_DAYS).optional().default(DEFAULT_HISTORY_DAYS).openapi({
    description: "How many days back to go; a long period is folded into at most 366 points of several days each",
    example: DEFAULT_HISTORY_DAYS,
    default: DEFAULT_HISTORY_DAYS,
    maximum: MAX_DAYS
  })
});

export const ListTransactionDaysResponseSchema = z.object({
  data: z.object({
    startsOn: z.string().nullable().openapi({ description: "The first day counted; null before any day is", example: "2021-03-08" }),
    points: z.array(
      z.object({
        day: z.string().openapi({ description: "The last day the point covers", example: "2026-12-22" }),
        dayCount: z.number().openapi({ description: "How many days the point adds up; divide by it for a daily average" }),
        transactionCount: z.number(),
        failedCount: z.number(),
        gasUsed: z.number(),
        gasWanted: z.number(),
        fees: z.array(CoinSchema).openapi({ description: "The fees paid, one coin per denom; failed transactions pay theirs too" })
      })
    )
  })
});

export const ListMessageTypesQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(MAX_DAYS).optional().default(DEFAULT_RECENT_DAYS).openapi({
    description: "How many of the latest counted days the recent counts cover",
    example: DEFAULT_RECENT_DAYS,
    default: DEFAULT_RECENT_DAYS,
    maximum: MAX_DAYS
  })
});

export const ListMessageTypesResponseSchema = z.object({
  data: z.array(
    z.object({
      type: z.string().openapi({ example: "/cosmos.bank.v1beta1.MsgSend" }),
      transactionCount: z.number().openapi({ description: "Transactions of every closed day that held a message of this type" }),
      failedCount: z.number(),
      recentTransactionCount: z.number().openapi({ description: "Those of the latest `days` days" }),
      recentFailedCount: z.number()
    })
  )
});

export type TransactionHistory = z.infer<typeof ListTransactionDaysResponseSchema>["data"];
export type MessageTypeCount = z.infer<typeof ListMessageTypesResponseSchema>["data"][number];
