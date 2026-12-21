import { z } from "@hono/zod-openapi";

/** Every block that froze a wallet is decompressed to count it, so one request reads a bounded stretch of the event log. */
export const MAX_WALLET_FREEZES_BLOCK_SPAN = 500_000;

export const CountOwnerWalletFreezesQuerySchema = z
  .object({
    firstHeight: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).openapi({ description: "The first block counted", example: 29880227 }),
    lastHeight: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).openapi({ description: "The last block counted", example: 29970000 })
  })
  .refine(query => query.firstHeight <= query.lastHeight, { path: ["firstHeight"], message: "firstHeight cannot be after lastHeight" })
  .refine(query => query.lastHeight - query.firstHeight < MAX_WALLET_FREEZES_BLOCK_SPAN, {
    path: ["firstHeight"],
    message: `At most ${MAX_WALLET_FREEZES_BLOCK_SPAN} blocks from firstHeight to lastHeight`
  });

export const CountOwnerWalletFreezesResponseSchema = z.object({
  data: z.object({
    count: z.number().openapi({ description: "Wallets a transaction froze, which is every freeze an owner or a grantee asked for" })
  })
});
