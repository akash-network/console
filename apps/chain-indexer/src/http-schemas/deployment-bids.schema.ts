import { z } from "@hono/zod-openapi";

import { MAX_ACCOUNT_ID } from "@src/http-schemas/account-id.schema";
import { CoinSchema } from "@src/http-schemas/blocks.schema";

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

export const ListDeploymentBidsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional().default(DEFAULT_LIMIT).openapi({
    description: "Bids to return",
    example: DEFAULT_LIMIT,
    default: DEFAULT_LIMIT,
    maximum: MAX_LIMIT
  }),
  after: z
    .string()
    .regex(/^\d{1,9}-\d{1,9}-\d{1,9}-\d{1,10}$/, "Invalid cursor")
    .refine(cursor => Number(cursor.split("-")[3]) <= MAX_ACCOUNT_ID, "Invalid cursor")
    .optional()
    .openapi({ description: "The `nextCursor` of the previous page", example: "1-1-0-42" })
});

export const BID_OUTCOMES = ["open", "won", "lost"] as const;

export const DeploymentBidSchema = z.object({
  gseq: z.number(),
  oseq: z.number(),
  bseq: z.number(),
  provider: z.string(),
  state: z.enum(["open", "active", "closed"]).openapi({ description: "The bid's state on chain; `active` means it was accepted and is now a lease" }),
  outcome: z.enum(BID_OUTCOMES).openapi({ description: "`won` when the bid became a lease, even one closed since; `lost` when it closed without one" }),
  price: CoinSchema.openapi({ description: "The price per block the provider bid, in a micro denom" }),
  microUsdPerBlock: z.number().nullable().openapi({
    description: "The price in millionths of a dollar per block: uakt at the AKT close of the day the bid was placed, uusdc and uact at par; null without that day's close"
  }),
  createdHeight: z.number(),
  createdAt: z.string().nullable(),
  closedHeight: z.number().nullable(),
  closedAt: z.string().nullable(),
  closedBySettlement: z.boolean().openapi({ description: "Whether the bid closed because its lease ran out of escrow at a settlement" })
});

export const ListDeploymentBidsResponseSchema = z.object({
  data: z.object({
    bids: z.array(DeploymentBidSchema),
    nextCursor: z.string().nullable().openapi({ description: "Pass as `after` to read the bids that follow; null on the last page" })
  })
});

export type BidOutcome = (typeof BID_OUTCOMES)[number];
export type DeploymentBid = z.infer<typeof DeploymentBidSchema>;
export type ListDeploymentBidsResponse = z.infer<typeof ListDeploymentBidsResponseSchema>;
