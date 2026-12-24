import { z } from "@hono/zod-openapi";

import { MAX_ACCOUNT_ID } from "@src/http-schemas/account-id.schema";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const DEFAULT_FLOW_DAYS = 30;
const MAX_FLOW_DAYS = 90;

export const STAKE_CHANGE_FILTERS = ["delegate", "undelegate", "redelegate"] as const;
const STAKE_CHANGE_TYPES = ["delegate", "undelegate", "cancel_undelegation", "redelegate_in", "redelegate_out"] as const;

const limitSchema = z.coerce.number().int().min(1).max(MAX_LIMIT).optional().default(DEFAULT_LIMIT).openapi({
  description: "Entries to return",
  example: DEFAULT_LIMIT,
  default: DEFAULT_LIMIT,
  maximum: MAX_LIMIT
});

function cursorSchema(pattern: RegExp, maxPosition: number, example: string) {
  return z
    .string()
    .regex(pattern, "Invalid cursor")
    .refine(cursor => Number(cursor.split("-")[1]) <= maxPosition, "Invalid cursor")
    .optional()
    .openapi({ description: "The `nextCursor` of the previous page", example });
}

const NextCursorSchema = z.string().nullable().openapi({ description: "Pass as `before` to read on; null on the last page" });

const ValidatorReferenceSchema = z.object({
  operatorAddress: z.string(),
  moniker: z.string().nullable(),
  avatarUrl: z.string().nullable()
});

export const ListValidatorDelegatorsQuerySchema = z.object({
  limit: limitSchema,
  before: cursorSchema(/^\d{1,20}\.\d{18}-\d{1,10}$/, MAX_ACCOUNT_ID, "1000000.000000000000000000-42")
});

export const ListValidatorDelegatorsResponseSchema = z.object({
  data: z.object({
    delegators: z.array(
      z.object({
        address: z.string(),
        amount: z.string().nullable().openapi({ description: "Uakt the delegation is worth at the validator's exchange rate, rounded down as the chain does" }),
        share: z.number().nullable().openapi({ description: "Part of all stake with the validator, from 0 to 1" })
      })
    ),
    nextCursor: NextCursorSchema
  })
});

export const ListValidatorStakeChangesQuerySchema = z.object({
  type: z.enum(STAKE_CHANGE_FILTERS).optional().openapi({
    description: "Only list these changes: `undelegate` includes cancelled undelegations, and `redelegate` both directions",
    example: "redelegate"
  }),
  limit: limitSchema,
  before: cursorSchema(/^\d{1,15}-\d{1,10}$/, MAX_ACCOUNT_ID, "1234567-0")
});

export const ListValidatorStakeChangesResponseSchema = z.object({
  data: z.object({
    changes: z.array(
      z.object({
        type: z.enum(STAKE_CHANGE_TYPES),
        delegator: z.string(),
        amount: z.string().openapi({ description: "Uakt, as asked for in the message" }),
        otherValidator: ValidatorReferenceSchema.nullable().openapi({ description: "Where a redelegation came from or went to; null for the other types" }),
        height: z.number(),
        datetime: z.string(),
        txHash: z.string()
      })
    ),
    nextCursor: NextCursorSchema
  })
});

export const ListValidatorStakeFlowsQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(MAX_FLOW_DAYS).optional().default(DEFAULT_FLOW_DAYS).openapi({
    description: "How many days back to add up",
    example: DEFAULT_FLOW_DAYS,
    default: DEFAULT_FLOW_DAYS,
    maximum: MAX_FLOW_DAYS
  })
});

export const ListValidatorStakeFlowsResponseSchema = z.object({
  data: z.object({
    delegated: z.string().openapi({ description: "Uakt newly delegated" }),
    undelegated: z.string().openapi({ description: "Uakt undelegated" }),
    undelegationCancelled: z
      .string()
      .openapi({ description: "Uakt that came back from cancelled undelegations, which may have started before the days counted" }),
    redelegatedIn: z.string().openapi({ description: "Uakt that came from other validators" }),
    redelegatedOut: z.string().openapi({ description: "Uakt that went to other validators" }),
    net: z.string().openapi({ description: "What all of these add up to; negative when more stake left than came" }),
    validators: z
      .array(z.object({ validator: ValidatorReferenceSchema, redelegatedIn: z.string(), redelegatedOut: z.string(), net: z.string() }))
      .openapi({ description: "The validators stake came from or went to, most moved first" })
  })
});

export type ValidatorReference = z.infer<typeof ValidatorReferenceSchema>;
export type ListValidatorDelegatorsQuery = z.infer<typeof ListValidatorDelegatorsQuerySchema>;
export type ValidatorDelegators = z.infer<typeof ListValidatorDelegatorsResponseSchema>["data"];
export type ListValidatorStakeChangesQuery = z.infer<typeof ListValidatorStakeChangesQuerySchema>;
export type ValidatorStakeChanges = z.infer<typeof ListValidatorStakeChangesResponseSchema>["data"];
export type ValidatorStakeFlows = z.infer<typeof ListValidatorStakeFlowsResponseSchema>["data"];
