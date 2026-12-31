import { z } from "@hono/zod-openapi";

import { MAX_ACCOUNT_ID } from "@src/http-schemas/account-id.schema";
import { CoinSchema } from "@src/http-schemas/blocks.schema";
import { VALIDATOR_STATUSES } from "@src/http-schemas/validator-status";

const DEFAULT_PROPOSALS_LIMIT = 20;
const DEFAULT_VOTES_LIMIT = 50;
const DEFAULT_DEPOSITS_LIMIT = 50;
const MAX_LIMIT = 100;

const PROPOSAL_STATUSES = ["deposit_period", "voting_period", "passed", "rejected", "failed", "deposit_not_met"] as const;
export const PROPOSAL_KINDS = ["text", "community_spend", "parameter_change", "software_upgrade", "ibc_client", "contract", "other"] as const;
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
  kind: z.enum(PROPOSAL_KINDS).optional().openapi({ description: "Only list proposals of this kind", example: "community_spend" }),
  limit: limitSchema(DEFAULT_PROPOSALS_LIMIT, "Proposals to return"),
  before: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional().openapi({ description: "The `nextCursor` of the previous page", example: 100 })
});

export const ProposalParamsSchema = z.object({
  id: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).openapi({ description: "Proposal id", example: 1 })
});

export const ListProposalVotesQuerySchema = z.object({
  option: z.enum(VOTE_OPTIONS).optional().openapi({ description: "Only list votes that give weight to this option", example: "no" }),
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
  title: z.string().nullable(),
  kind: z.enum(PROPOSAL_KINDS).openapi({
    description:
      "What the first message of the proposal does; a proposal without messages is a text proposal, and one whose messages were not stored is `other`"
  }),
  status: z
    .enum(PROPOSAL_STATUSES)
    .openapi({ description: "`failed` passed the vote but could not be executed; `deposit_not_met` never reached voting, and the chain has since dropped it" }),
  proposer: z.string().nullable(),
  submitHeight: z.number().nullable().openapi({ description: "Null for a proposal the chain carried over in its genesis" }),
  submitTime: z.string().nullable(),
  depositEndTime: z.string().nullable(),
  votingStartTime: z.string().nullable(),
  votingEndTime: z.string().nullable(),
  totalDeposit: z.array(CoinSchema)
});

export const ListProposalsResponseSchema = z.object({
  data: z.object({
    proposals: z.array(ProposalSummarySchema),
    statusCounts: z.record(z.enum(PROPOSAL_STATUSES), z.number()).openapi({ description: "How many proposals have each status, whatever the filters" }),
    nextCursor: z.number().nullable().openapi({ description: "Pass as `before` to read older proposals; null on the last page" })
  })
});

const TallySchema = z.object({ yes: z.string(), abstain: z.string(), no: z.string(), noWithVeto: z.string() });

const TallyRulesSchema = z.object({
  quorum: z.string().openapi({ description: "Share of the bonded stake that has to vote", example: "0.334000000000000000" }),
  threshold: z.string().openapi({ description: "Share of the votes other than abstain that has to be yes", example: "0.500000000000000000" }),
  vetoThreshold: z.string().openapi({ description: "Share of the votes above which no with veto rejects the proposal", example: "0.334000000000000000" })
});

export const GetProposalResponseSchema = z.object({
  data: ProposalSummarySchema.extend({
    summary: z.string().nullable(),
    metadata: z.string().nullable(),
    messages: z.array(
      z.object({
        type: z.string().openapi({ description: "Type url", example: "/cosmos.distribution.v1beta1.MsgCommunityPoolSpend" }),
        content: z.record(z.string(), z.unknown()).nullable().openapi({ description: "Null when the message cannot be read or is too large to serve" })
      })
    ),
    finalTally: TallySchema.nullable().openapi({
      description: "The chain's power-weighted final tally; null until the gov-proposals job copies it from the chain"
    }),
    liveTally: TallySchema.extend({ height: z.number(), time: z.string() })
      .nullable()
      .openapi({
        description: "The chain's running tally, copied every minute while voting is open and served until the final tally is known; null otherwise"
      }),
    expedited: z
      .boolean()
      .nullable()
      .openapi({ description: "An expedited proposal has a shorter vote and a higher threshold; null until copied from the chain" }),
    failedReason: z.string().nullable().openapi({ description: "Why the chain could not execute a proposal that passed" }),
    bondedTokens: z.string().nullable().openapi({
      description:
        "The stake bonded when voting ended, or now while it is open, which turnout is a share of; null before voting and for votes older than the balance ledger"
    }),
    tallyRules: TallyRulesSchema.nullable().openapi({
      description: "The chain's current rules for a proposal like this one; null until the network-info job has run"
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

export const CastVoteSchema = z.object({
  options: z.array(z.object({ option: z.enum(VOTE_OPTIONS), weight: z.string() })),
  height: z.number().openapi({ description: "The block of the voter's latest vote" }),
  datetime: z.string().nullable(),
  txHash: z.string().nullable().openapi({ description: "The transaction of the voter's latest vote" })
});

export const ProposalVoteSchema = CastVoteSchema.extend({ voter: z.string() });

export const ListProposalVotesResponseSchema = z.object({
  data: z.object({
    votes: z.array(ProposalVoteSchema),
    nextCursor: z.string().nullable().openapi({ description: "Pass as `before` to read older votes; null on the last page" })
  })
});

export const ListProposalValidatorVotesResponseSchema = z.object({
  data: z
    .array(
      z.object({
        operatorAddress: z.string(),
        accountAddress: z.string().nullable(),
        moniker: z.string().nullable(),
        avatarUrl: z.string().nullable(),
        status: z.enum(VALIDATOR_STATUSES).nullable(),
        tokens: z.string().nullable().openapi({ description: "The validator's voting power now, in uakt, which may differ from when it voted" }),
        vote: CastVoteSchema.nullable()
      })
    )
    .openapi({ description: "The bonded validators and those that voted, most tokens first; `vote` is null for one that did not vote" })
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

export type VoteOption = (typeof VOTE_OPTIONS)[number];
export type ListProposalValidatorVotesResponse = z.infer<typeof ListProposalValidatorVotesResponseSchema>;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];
export type ProposalSummary = z.infer<typeof ProposalSummarySchema>;
export type ProposalDetail = z.infer<typeof GetProposalResponseSchema>["data"];
export type ListProposalsResponse = z.infer<typeof ListProposalsResponseSchema>;
export type ListProposalVotesResponse = z.infer<typeof ListProposalVotesResponseSchema>;
export type ListProposalDepositsResponse = z.infer<typeof ListProposalDepositsResponseSchema>;
