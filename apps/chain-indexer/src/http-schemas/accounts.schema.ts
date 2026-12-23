import { z } from "@hono/zod-openapi";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

const SnapshotSchema = z.object({
  height: z.number().openapi({ description: "The block the ranking was computed at; the staked parts are as of the last staking snapshot before it" }),
  time: z.string().openapi({ description: "Time of the block at that height" }),
  supply: z.string().nullable().openapi({ description: "Total supply in uakt; null until the first network snapshot" })
});

const ShareSchema = z.number().nullable().openapi({ description: "Part of the total supply, from 0 to 1; null while the supply is unknown" });

export const ListAccountsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional().default(DEFAULT_LIMIT).openapi({
    description: "Accounts to return",
    example: DEFAULT_LIMIT,
    default: DEFAULT_LIMIT,
    maximum: MAX_LIMIT
  }),
  before: z
    .string()
    .regex(/^\d{1,9}$/, "Invalid cursor")
    .optional()
    .openapi({ description: "The `nextCursor` of the previous page", example: "50" })
});

export const ListAccountsResponseSchema = z.object({
  data: SnapshotSchema.extend({
    accounts: z.array(
      z.object({
        rank: z.number(),
        address: z.string(),
        isModuleAccount: z.boolean().openapi({ description: "Whether the chain itself owns the account" }),
        available: z.string().openapi({ description: "Uakt in the account, vesting included" }),
        delegated: z.string().openapi({ description: "Uakt staked with validators, at their exchange rates" }),
        unbonding: z.string().openapi({ description: "Uakt on its way back from a validator" }),
        total: z.string(),
        share: ShareSchema
      })
    ),
    nextCursor: z.string().nullable().openapi({ description: "Pass as `before` to read on; null on the last page" })
  })
});

export const GetAccountDistributionResponseSchema = z.object({
  data: SnapshotSchema.extend({
    accounts: z.number().openapi({ description: "Accounts that hold any AKT" }),
    groups: z.array(
      z.object({
        minimum: z.string().openapi({ description: "Least uakt an account of this group holds; it holds less than the next group's" }),
        accounts: z.number(),
        amount: z.string().openapi({ description: "Uakt the group holds together" }),
        share: ShareSchema
      })
    ),
    largest: z.array(
      z.object({
        accounts: z.number().openapi({ description: "How many of the largest accounts are added up", example: 10 }),
        amount: z.string(),
        share: ShareSchema
      })
    )
  })
});

export type ListAccountsQuery = z.infer<typeof ListAccountsQuerySchema>;
export type ListAccountsResponse = z.infer<typeof ListAccountsResponseSchema>;
export type GetAccountDistributionResponse = z.infer<typeof GetAccountDistributionResponseSchema>;
