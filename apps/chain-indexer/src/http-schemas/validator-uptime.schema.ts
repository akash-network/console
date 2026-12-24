import { z } from "@hono/zod-openapi";

export const BLOCK_SIGNATURE_STATUSES = ["commit", "nil", "missed", "none"] as const;

export const GetValidatorUptimeParamsSchema = z.object({
  address: z
    .string()
    .regex(/^(akashvaloper1[02-9ac-hj-np-z]{38,58}|akashvalcons1[02-9ac-hj-np-z]{38,58}|[0-9A-Fa-f]{40})$/, "Invalid validator address")
    .openapi({
      description: "The validator's operator address, its bech32 consensus address or its consensus address in hex",
      example: "akashvaloper1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq"
    })
});

const UptimeWindowSchema = z.object({
  window: z.number().openapi({ description: "How many of the latest committed heights uptime covers" }),
  fromHeight: z.number().nullable().openapi({ description: "Oldest height counted; null until a commit is stored" }),
  toHeight: z.number().nullable().openapi({ description: "Newest height counted, the block before the latest indexed one" })
});

const UptimeCountsSchema = z.object({
  signed: z.number().openapi({ description: "Heights the validator precommitted, for the block or for nil, as the chain's liveness tracking counts them" }),
  missed: z.number().openapi({ description: "Heights the validator was in the set and did not precommit" }),
  ratio: z.number().nullable().openapi({ description: "Signed over signed plus missed, from 0 to 1; null when the validator was in none of the counted sets" })
});

const ValidatorIdentitySchema = z.object({
  operatorAddress: z.string().nullable().openapi({ description: "Null when no indexed validator has this consensus address" }),
  hexAddress: z.string().openapi({ description: "Consensus address in hex, the form commit signatures name the validator by" }),
  moniker: z.string().nullable()
});

export const ValidatorUptimeSchema = ValidatorIdentitySchema.merge(UptimeCountsSchema);

export const UptimeSchema = UptimeWindowSchema.merge(UptimeCountsSchema).openapi({
  description: "Signed and missed heights over the latest committed heights the indexer keeps signatures for"
});

export const ListValidatorUptimeResponseSchema = z.object({
  data: UptimeWindowSchema.extend({
    validators: z.array(ValidatorUptimeSchema).openapi({ description: "Every validator in a counted set, most missed first" })
  })
});

export const RecentBlockSignatureSchema = z.object({
  height: z.number(),
  signature: z.enum(BLOCK_SIGNATURE_STATUSES).openapi({
    description: "`commit` and `nil` are precommits for the block and for nil, `missed` an absent one, `none` a height whose set did not include the validator"
  }),
  proposed: z.boolean().openapi({ description: "Whether the validator proposed the block at this height" })
});

export const GetValidatorUptimeResponseSchema = z.object({
  data: ValidatorIdentitySchema.extend({
    uptime: UptimeSchema,
    recentBlocks: z.array(RecentBlockSignatureSchema).openapi({ description: "The latest committed heights, newest first" })
  })
});

export type BlockSignatureStatus = (typeof BLOCK_SIGNATURE_STATUSES)[number];
export type ValidatorIdentity = z.infer<typeof ValidatorIdentitySchema>;
export type UptimeWindow = z.infer<typeof UptimeWindowSchema>;
export type UptimeCounts = z.infer<typeof UptimeCountsSchema>;
export type Uptime = z.infer<typeof UptimeSchema>;
export type ValidatorUptimeList = z.infer<typeof ListValidatorUptimeResponseSchema>["data"];
export type ValidatorUptimeDetail = z.infer<typeof GetValidatorUptimeResponseSchema>["data"];
export type RecentBlockSignature = z.infer<typeof RecentBlockSignatureSchema>;
