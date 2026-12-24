import { z } from "@hono/zod-openapi";

import { MAX_INDEXED_MEMO_LENGTH } from "@src/db/schema";

export const ListProviderLeaseRevenuesQuerySchema = z.object({
  memo: z
    .string()
    .min(1)
    .max(MAX_INDEXED_MEMO_LENGTH)
    .refine(memo => !memo.includes("\u0000"), "A memo cannot hold a NUL character")
    .openapi({ description: "The memo of the transactions that created the leases", example: "managed wallet tx" }),
  afterHeight: z.coerce
    .number()
    .int()
    .min(0)
    .max(Number.MAX_SAFE_INTEGER)
    .openapi({ description: "Leases created in this block and before it are left out", example: 18515430 })
});

export const ProviderLeaseRevenueSchema = z.object({
  hostUri: z.string(),
  usdEarned: z.string().openapi({ description: "What the provider's uusdc and uact leases cost up to now or their close, in dollars" })
});

export const ListProviderLeaseRevenuesResponseSchema = z.object({
  data: z.array(ProviderLeaseRevenueSchema)
});

export type ProviderLeaseRevenue = z.infer<typeof ProviderLeaseRevenueSchema>;
