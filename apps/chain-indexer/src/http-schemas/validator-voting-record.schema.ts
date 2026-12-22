import { z } from "@hono/zod-openapi";

import { CastVoteSchema, ProposalSummarySchema } from "@src/http-schemas/proposals.schema";

export const VotingRecordSchema = z
  .object({
    createdTime: z.string().nullable().openapi({ description: "When the validator was created; null for one that came with the chain's genesis" }),
    possible: z.number().openapi({ description: "Proposals whose voting ended after the validator was created" }),
    cast: z.number().openapi({ description: "How many of those it voted on" })
  })
  .openapi({ description: "Votes the validator cast out of those it could have" });

export const ListValidatorProposalVotesResponseSchema = z.object({
  data: VotingRecordSchema.extend({
    proposals: z
      .array(
        ProposalSummarySchema.pick({ id: true, title: true, kind: true, status: true, votingEndTime: true }).extend({
          vote: CastVoteSchema.omit({ txHash: true }).nullable()
        })
      )
      .openapi({ description: "Every proposal it could vote on, newest first, the ones still in voting included; `vote` is null for one it did not vote on" })
  })
});

export type VotingRecord = z.infer<typeof VotingRecordSchema>;
export type ValidatorProposalVotes = z.infer<typeof ListValidatorProposalVotesResponseSchema>["data"];
