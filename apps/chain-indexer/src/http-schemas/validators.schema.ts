import { z } from "@hono/zod-openapi";

import { BlockSummarySchema, CoinSchema } from "@src/http-schemas/blocks.schema";
import { VALIDATOR_STATUSES } from "@src/http-schemas/validator-status";
import { RecentBlockSignatureSchema, UptimeSchema } from "@src/http-schemas/validator-uptime.schema";
import { VotingRecordSchema } from "@src/http-schemas/validator-voting-record.schema";

export const ListValidatorsQuerySchema = z.object({
  status: z.enum(VALIDATOR_STATUSES).optional().openapi({ description: "Only list validators with this bond status", example: "bonded" })
});

export const GetValidatorParamsSchema = z.object({
  operatorAddress: z
    .string()
    .regex(/^akashvaloper1[02-9ac-hj-np-z]{38,58}$/, "Invalid validator operator address")
    .openapi({ description: "Validator operator address", example: "akashvaloper1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq" })
});

export const ValidatorCommissionSchema = z.object({
  rate: z.string().nullable(),
  maxRate: z.string().nullable(),
  maxChangeRate: z.string().nullable()
});

export const ValidatorSchema = z.object({
  operatorAddress: z.string(),
  accountAddress: z.string().nullable().openapi({ description: "Account address of the validator's operator" }),
  consensusAddress: z.string().nullable().openapi({ description: "Bech32 consensus address, the form block signatures name the validator by" }),
  hexAddress: z.string().nullable().openapi({ description: "Consensus address in hex, the form a block names its proposer by" }),
  moniker: z.string().nullable(),
  identity: z.string().nullable(),
  website: z.string().nullable(),
  avatarUrl: z.string().nullable().openapi({ description: "Keybase picture of the validator's identity" }),
  status: z.enum(VALIDATOR_STATUSES).nullable().openapi({ description: "Bond status as of the latest staking snapshot; null before the first one" }),
  jailed: z.boolean(),
  tokens: z.string().nullable().openapi({ description: "Bonded uakt, the validator's voting power" }),
  votingPowerShare: z
    .number()
    .nullable()
    .openapi({ description: "Share of the bonded validators' tokens, from 0 to 1; null for a validator that is not bonded" }),
  delegatorShares: z.string().nullable(),
  commission: ValidatorCommissionSchema,
  uptime: UptimeSchema,
  votingRecord: VotingRecordSchema
});

export const ListValidatorsResponseSchema = z.object({
  data: z.array(ValidatorSchema).openapi({ description: "Validators, most tokens first" })
});

export const GetValidatorResponseSchema = z.object({
  data: ValidatorSchema.extend({
    details: z.string().nullable(),
    securityContact: z.string().nullable(),
    minSelfDelegation: z.string().nullable(),
    unbondingHeight: z.number().nullable(),
    unbondingTime: z.string().nullable(),
    inactiveSince: z
      .string()
      .nullable()
      .openapi({ description: "When a validator that is not bonded left the active set, which for a jailed one is when it was jailed; null when unknown" }),
    selfDelegation: z
      .string()
      .nullable()
      .openapi({ description: "Uakt the operator's own account delegates to the validator, as of the latest staking snapshot" }),
    outstandingRewards: z
      .array(CoinSchema)
      .nullable()
      .openapi({
        description:
          "Rewards nobody has withdrawn yet, for the validator and its delegators together, its commission included, as of the latest staking snapshot"
      }),
    accumulatedCommission: z
      .array(CoinSchema)
      .nullable()
      .openapi({ description: "Commission the validator has not withdrawn yet, as of the latest staking snapshot" }),
    delegatorCount: z.number().openapi({ description: "Accounts delegating to the validator as of the latest staking snapshot" }),
    recentBlocks: z.object({
      window: z.number().openapi({ description: "How many of the latest indexed blocks were counted" }),
      proposed: z.number().openapi({ description: "How many of them the validator proposed" }),
      signatures: z
        .array(RecentBlockSignatureSchema)
        .openapi({ description: "The latest 100 committed heights, newest first, with the validator's precommit and whether it proposed the block" })
    })
  })
});

const DEFAULT_BLOCKS_LIMIT = 20;
const MAX_BLOCKS_LIMIT = 100;

export const ListValidatorBlocksQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_BLOCKS_LIMIT).optional().default(DEFAULT_BLOCKS_LIMIT).openapi({
    description: "Blocks to return",
    example: DEFAULT_BLOCKS_LIMIT,
    default: DEFAULT_BLOCKS_LIMIT,
    maximum: MAX_BLOCKS_LIMIT
  }),
  before: z.coerce
    .number()
    .int()
    .min(1)
    .max(Number.MAX_SAFE_INTEGER)
    .optional()
    .openapi({ description: "The `nextCursor` of the previous page", example: 12121212 })
});

export const ListValidatorBlocksResponseSchema = z.object({
  data: z.object({
    blocks: z.array(BlockSummarySchema.omit({ proposer: true })),
    nextCursor: z.number().nullable().openapi({ description: "Pass as `before` to read older blocks; null on the last page" })
  })
});

export type ListValidatorBlocksQuery = z.infer<typeof ListValidatorBlocksQuerySchema>;
export type ValidatorBlocks = z.infer<typeof ListValidatorBlocksResponseSchema>["data"];
export type ValidatorStatus = (typeof VALIDATOR_STATUSES)[number];
export type Validator = z.infer<typeof ValidatorSchema>;
export type ValidatorDetail = z.infer<typeof GetValidatorResponseSchema>["data"];
