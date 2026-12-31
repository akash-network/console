import { z } from "@hono/zod-openapi";

import { readableLine } from "@src/lib/readable-text/readable-text";

export const MAX_SEARCH_QUERY_LENGTH = 128;

export const SearchQuerySchema = z.object({
  q: readableLine(z.string().trim().min(1).max(MAX_SEARCH_QUERY_LENGTH)).openapi({
    description:
      "A block height or hash, transaction hash, account address, validator operator or consensus address (bech32 or hex), the start of a validator moniker, or a proposal id",
    example: "akashvaloper1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq"
  })
});

const BlockResultSchema = z.object({ type: z.literal("block"), height: z.number() });

const TransactionResultSchema = z.object({ type: z.literal("transaction"), hash: z.string(), height: z.number() });

const AccountResultSchema = z.object({ type: z.literal("account"), address: z.string() });

const ValidatorResultSchema = z.object({ type: z.literal("validator"), operatorAddress: z.string(), moniker: z.string().nullable() });

const ProposalResultSchema = z.object({ type: z.literal("proposal"), id: z.number(), title: z.string().nullable() });

export const SearchResultSchema = z.discriminatedUnion("type", [
  BlockResultSchema,
  TransactionResultSchema,
  AccountResultSchema,
  ValidatorResultSchema,
  ProposalResultSchema
]);

export const SearchResponseSchema = z.object({
  data: z.array(SearchResultSchema).openapi({ description: "Everything the query names, at most 10 entries; empty when nothing matches" })
});

export type SearchResult = z.infer<typeof SearchResultSchema>;
