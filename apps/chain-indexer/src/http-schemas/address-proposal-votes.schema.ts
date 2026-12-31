import { z } from "@hono/zod-openapi";

import { CastVoteSchema, ProposalSummarySchema } from "@src/http-schemas/proposals.schema";

export const ListAddressProposalVotesResponseSchema = z.object({
  data: z
    .array(ProposalSummarySchema.pick({ id: true, title: true, kind: true, status: true }).extend({ vote: CastVoteSchema.omit({ txHash: true }) }))
    .openapi({
      description: "The latest vote of the address on each proposal it voted on, newest proposal first"
    })
});

export type AddressProposalVotes = z.infer<typeof ListAddressProposalVotesResponseSchema>["data"];
