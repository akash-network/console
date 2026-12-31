import { z } from "@hono/zod-openapi";

const DEFAULT_DAYS = 365;
const MAX_DAYS = 10_000;

export const ListActiveAccountsQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(MAX_DAYS).optional().default(DEFAULT_DAYS).openapi({
    description: "How many days back to go; a long period is thinned out to at most 366 points",
    example: DEFAULT_DAYS,
    default: DEFAULT_DAYS,
    maximum: MAX_DAYS
  })
});

export const ListActiveAccountsResponseSchema = z.object({
  data: z.object({
    startsOn: z.string().nullable().openapi({ description: "The first day with a count; null before any day is counted", example: "2021-03-08" }),
    points: z.array(
      z.object({
        day: z.string().openapi({ example: "2026-12-22" }),
        daily: z.number().openapi({ description: "Accounts that signed at least one transaction that day, failed ones included" }),
        weekly: z.number().openapi({ description: "Accounts that did in the 7 days ending with that day" }),
        monthly: z.number().openapi({ description: "Accounts that did in the 30 days ending with that day" }),
        firstSeen: z
          .number()
          .openapi({ description: "Accounts that signed for the first time ever since the point before, or on that day for the first point" })
      })
    )
  })
});

export type ActiveAccounts = z.infer<typeof ListActiveAccountsResponseSchema>["data"];
