import { z } from "@hono/zod-openapi";

import { DENOM_PATTERN } from "@src/http-schemas/address-balance-ledger.schema";

const DEFAULT_HOLDERS = 50;
const MAX_HOLDERS = 100;

export const TokenSchema = z.object({
  denom: z.string().openapi({ example: "ibc/2E5D0AC026AC1AFA65A23023BA4F24BB8DDF94F118EDC0BAD6F625BFC557CDED" }),
  path: z.string().nullable().openapi({
    description: "For a token from another chain, the channels it came through followed by its name on its own chain; its hash is the denom",
    example: "transfer/channel-17/uatom"
  }),
  symbol: z.string().nullable().openapi({ description: "Null for a token no public registry names by its exact path", example: "ATOM" }),
  name: z.string().nullable(),
  decimals: z.number().nullable().openapi({ description: "How many decimals the symbol's unit has over the denom's; null without a symbol" }),
  route: z.array(z.string()).openapi({
    description: "The chains it came through, the one it is from last; empty for a token of Akash and for one without a symbol",
    example: ["Cosmos Hub"]
  }),
  supply: z.string().openapi({ description: "What there is of it on Akash, in the denom's unit" }),
  communityPool: z.string().openapi({ description: "The part of the supply in the community pool, whose account is not counted as a holder" }),
  holders: z.number().nullable().openapi({ description: "Accounts with a balance; null until the jobs role has counted them" }),
  priceUsd: z.number().nullable().openapi({ description: "Price of one unit of the symbol; null when no market quotes it" })
});

export const ListTokensResponseSchema = z.object({
  data: z.object({
    height: z.number().openapi({ description: "The block the supply was read at" }),
    time: z.string(),
    tokens: z.array(TokenSchema).openapi({ description: "By denom" })
  })
});

export const ListTokenHoldersQuerySchema = z.object({
  denom: z
    .string()
    .regex(DENOM_PATTERN, "Invalid denom")
    .refine(denom => denom !== "uakt", "AKT is staked too, so its holders are ranked by GET /v1/accounts")
    .openapi({ example: "uact" }),
  limit: z.coerce.number().int().min(1).max(MAX_HOLDERS).optional().default(DEFAULT_HOLDERS).openapi({
    description: "Number of holders to return",
    example: DEFAULT_HOLDERS,
    default: DEFAULT_HOLDERS,
    maximum: MAX_HOLDERS
  })
});

export const ListTokenHoldersResponseSchema = z.object({
  data: z.array(z.object({ address: z.string(), amount: z.string() })).openapi({ description: "Largest first; empty for a token nobody holds" })
});

export type Token = z.infer<typeof TokenSchema>;
export type TokenList = z.infer<typeof ListTokensResponseSchema>["data"];
