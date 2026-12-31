import { z } from "@hono/zod-openapi";

import { WindowTimeSchema } from "@src/http-schemas/window-time.schema";

export const DEFAULT_FAILURE_STATS_DAYS = 7;
export const MAX_FAILURE_STATS_DAYS = 31;

export const ListTransactionFailureStatsQuerySchema = z.object({
  from: WindowTimeSchema.optional()
    .openapi({ description: `Block time the window starts at, inclusive; ${DEFAULT_FAILURE_STATS_DAYS} days before \`to\` when omitted`, example: "2026-12-01T00:00:00.000Z" }),
  to: WindowTimeSchema.optional()
    .openapi({ description: `Block time the window ends at, exclusive; now when omitted. The window spans at most ${MAX_FAILURE_STATS_DAYS} days`, example: "2026-12-08T00:00:00.000Z" })
});

export const TransactionFailureCountSchema = z.object({
  codespace: z.string().nullable().openapi({ description: "The module that rejected the transaction, null when the chain reported none" }),
  code: z.number(),
  messageType: z.string().nullable().openapi({ description: "The type of the transaction's first message, null for a transaction without one" }),
  count: z.number()
});

export const ListTransactionFailureStatsResponseSchema = z.object({
  data: z.object({
    from: z.string(),
    to: z.string(),
    total: z.number(),
    failures: z.array(TransactionFailureCountSchema).openapi({ description: "Most frequent first" })
  })
});

export type ListTransactionFailureStatsQuery = z.infer<typeof ListTransactionFailureStatsQuerySchema>;
export type TransactionFailureCount = z.infer<typeof TransactionFailureCountSchema>;
export type ListTransactionFailureStatsResponse = z.infer<typeof ListTransactionFailureStatsResponseSchema>;
