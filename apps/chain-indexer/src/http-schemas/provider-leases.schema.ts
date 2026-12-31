import { z } from "@hono/zod-openapi";

import { CoinSchema } from "@src/http-schemas/blocks.schema";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/** Bech32 account addresses on Akash: 38 characters for 20-byte keys, 58 for 32-byte module accounts. */
const AKASH_ADDRESS_PATTERN = /^akash1[02-9ac-hj-np-z]{38,58}$/;

export const LEASE_STATES = ["active", "closed"] as const;

export const ListProviderLeasesParamsSchema = z.object({
  owner: z.string().regex(AKASH_ADDRESS_PATTERN, "Invalid akash address").openapi({
    description: "Provider owner",
    example: "akash1xvavd9cad6cxk4k3ac8jwsahfwp4xlwe2s08nv"
  })
});

export const ListProviderLeasesQuerySchema = z.object({
  state: z
    .enum([...LEASE_STATES, "all"])
    .optional()
    .default("all")
    .openapi({ description: "Only list active or closed leases", example: "active", default: "all" }),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional().default(DEFAULT_LIMIT).openapi({
    description: "Leases to return",
    example: DEFAULT_LIMIT,
    default: DEFAULT_LIMIT,
    maximum: MAX_LIMIT
  }),
  before: z
    .string()
    .regex(/^\d{1,15}-\d{1,18}-\d{1,9}-\d{1,9}-\d{1,9}$/, "Invalid cursor")
    .optional()
    .openapi({ description: "The `nextCursor` of the previous page", example: "1234567-42-1-1-0" })
});

export const ProviderLeaseSchema = z.object({
  owner: z.string().openapi({ description: "The deployment's owner" }),
  dseq: z.string(),
  gseq: z.number(),
  oseq: z.number(),
  bseq: z.number(),
  state: z.enum(LEASE_STATES).openapi({
    description: "`active` while the lease is open and its escrow lasts past the newest block, as the network stats count it; `closed` otherwise"
  }),
  price: CoinSchema.openapi({ description: "The price per block, in a micro denom" }),
  microUsdPerBlock: z.number().nullable().openapi({
    description: "The price in millionths of a dollar per block: uakt at the AKT close of the day the lease was created, uusdc and uact at par; null without that day's close"
  }),
  createdHeight: z.number(),
  createdAt: z.string(),
  closedHeight: z.number().nullable().openapi({ description: "Null until the lease is closed on chain, which a lease whose escrow ran out can wait for" }),
  closedAt: z.string().nullable(),
  predictedClosedHeight: z.string().openapi({ description: "The block the deployment's escrow runs out at, at the current rate" })
});

export const ListProviderLeasesResponseSchema = z.object({
  data: z.object({
    leases: z.array(ProviderLeaseSchema),
    nextCursor: z.string().nullable().openapi({ description: "Pass as `before` to read older leases; null on the last page" })
  })
});

export type ListProviderLeasesQuery = z.infer<typeof ListProviderLeasesQuerySchema>;
export type ListProviderLeasesResponse = z.infer<typeof ListProviderLeasesResponseSchema>;
