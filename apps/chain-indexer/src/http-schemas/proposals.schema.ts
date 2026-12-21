import { z } from "@hono/zod-openapi";

import { MAX_ACCOUNT_ID } from "@src/http-schemas/account-id.schema";
import { CoinSchema } from "@src/http-schemas/blocks.schema";

const DEFAULT_PROPOSALS_LIMIT = 20;
const DEFAULT_VOTES_LIMIT = 50;
const DEFAULT_DEPOSITS_LIMIT = 50;
const MAX_LIMIT = 100;

const PROPOSAL_STATUSES = ["deposit_period", "voting_period", "passed", "rejected", "failed"] as const;
const VOTE_OPTIONS = ["yes", "abstain", "no", "no_with_veto"] as const;

function limitSchema(defaultLimit: number, description: string) {
  return z.coerce.number().int().min(1).max(MAX_LIMIT).optional().default(defaultLimit).openapi({
    description,
    example: defaultLimit,
    default: defaultLimit,
    maximum: MAX_LIMIT
  });
}

export const ListProposalsQuerySchema = z.object({
  status: z.enum(PROPOSAL_STATUSES).optional().openapi({ description: "Only list proposals with this status", example: "voting_period" }),
  limit: limitSchema(DEFAULT_PROPOSALS_LIMIT, "Proposals to return"),
  before: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional().openapi({ description: "The `nextCursor` of the previous page", example: 100 })
});

export const ProposalParamsSchema = z.object({
  id: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).openapi({ description: "Proposal id", example: 1 })
});

export const ListProposalVotesQuerySchema = z.object({
  limit: limitSchema(DEFAULT_VOTES_LIMIT, "Votes to return"),
  before: z
    .string()
    .regex(/^\d{1,15}-\d{1,10}$/, "Invalid cursor")
    .refine(cursor => Number(cursor.split("-")[1]) <= MAX_ACCOUNT_ID, "Invalid cursor")
    .optional()
    .openapi({ description: "The `nextCursor` of the previous page", example: "1234567-42" })
});

export const ListProposalDepositsQuerySchema = z.object({
  limit: limitSchema(DEFAULT_DEPOSITS_LIMIT, "Deposits to return"),
  before: ListProposalVotesQuerySchema.shape.before
});

export const ProposalSummarySchema = z.object({
  id: z.number(),
  title: z.string().nullable().openapi({ description: "Set for a gov v1 proposal; a v1beta1 proposal keeps its title in `messages` on the detail" }),
  status: z.enum(PROPOSAL_STATUSES),
  proposer: z.string().nullable(),
  submitHeight: z.number(),
  submitTime: z.string().nullable(),
  depositEndTime: z.string().nullable(),
  votingStartTime: z.string().nullable(),
  votingEndTime: z.string().nullable(),
  totalDeposit: z.array(CoinSchema)
});

export const ListProposalsResponseSchema = z.object({
  data: z.object({
    proposals: z.array(ProposalSummarySchema),
    nextCursor: z.number().nullable().openapi({ description: "Pass as `before` to read older proposals; null on the last page" })
  })
});

const TallySchema = z.object({ yes: z.string(), abstain: z.string(), no: z.string(), noWithVeto: z.string() });

export const GetProposalResponseSchema = z.object({
  data: ProposalSummarySchema.extend({
    summary: z.string().nullable(),
    metadata: z.string().nullable(),
    messages: z.unknown().openapi({ description: "The proposal's messages as stored, or a v1beta1 proposal's legacy content" }),
    finalTally: TallySchema.nullable().openapi({
      description: "The chain's power-weighted final tally; null until the gov-proposals job copies it from the chain"
    }),
    votes: z.object({
      total: z.number(),
      yes: z.number(),
      abstain: z.number(),
      no: z.number(),
      noWithVeto: z.number()
    })
  }).openapi({ description: "`votes` counts voters, not voting power: a weighted vote counts once for each option it gives weight to" })
});

export const ProposalVoteSchema = z.object({
  voter: z.string(),
  options: z.array(z.object({ option: z.enum(VOTE_OPTIONS), weight: z.string() })),
  height: z.number().openapi({ description: "The block of the voter's latest vote" })
});

export const ListProposalVotesResponseSchema = z.object({
  data: z.object({
    votes: z.array(ProposalVoteSchema),
    nextCursor: z.string().nullable().openapi({ description: "Pass as `before` to read older votes; null on the last page" })
  })
});

export const ProposalDepositSchema = z.object({
  depositor: z.string(),
  amount: z.array(CoinSchema),
  height: z.number(),
  datetime: z.string().nullable()
});

export const ListProposalDepositsResponseSchema = z.object({
  data: z.object({
    deposits: z.array(ProposalDepositSchema).openapi({ description: "A depositor's deposits in the same block are summed into one" }),
    nextCursor: z.string().nullable().openapi({ description: "Pass as `before` to read older deposits; null on the last page" })
  })
});

export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];
export type ProposalSummary = z.infer<typeof ProposalSummarySchema>;
export type ProposalDetail = z.infer<typeof GetProposalResponseSchema>["data"];
export type ListProposalsResponse = z.infer<typeof ListProposalsResponseSchema>;
export type ListProposalVotesResponse = z.infer<typeof ListProposalVotesResponseSchema>;
export type ListProposalDepositsResponse = z.infer<typeof ListProposalDepositsResponseSchema>;
