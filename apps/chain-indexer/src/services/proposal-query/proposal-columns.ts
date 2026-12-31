import { sql } from "drizzle-orm";

import { Proposals, ProposalVotes } from "@src/db/schema";
import type { ProposalKind, ProposalStatus } from "@src/http-schemas/proposals.schema";

/** The chain deletes a proposal whose deposit ran out before voting, while `failed` on the chain means a passed proposal that could not be executed. */
export const PROPOSAL_STATUS = sql<ProposalStatus>`CASE
  WHEN ${Proposals.status} = 'failed' AND ${Proposals.votingStartTime} IS NULL
    AND NOT EXISTS (SELECT 1 FROM ${ProposalVotes} WHERE ${ProposalVotes.proposalId} = ${Proposals.id})
  THEN 'deposit_not_met' ELSE ${Proposals.status}::text END`;

const FIRST_MESSAGE_TYPE = sql`COALESCE(${Proposals.messages}->0->>'typeUrl', ${Proposals.messages}->>'typeUrl')`;

export const PROPOSAL_KIND = sql<ProposalKind>`CASE
  WHEN ${Proposals.messages} IS NULL THEN 'other'
  WHEN ${FIRST_MESSAGE_TYPE} IS NULL OR ${FIRST_MESSAGE_TYPE} LIKE '%.TextProposal' THEN 'text'
  WHEN ${FIRST_MESSAGE_TYPE} LIKE '%CommunityPoolSpend%' THEN 'community_spend'
  WHEN ${FIRST_MESSAGE_TYPE} LIKE '%.ParameterChangeProposal' OR ${FIRST_MESSAGE_TYPE} LIKE '%.MsgUpdateParams' THEN 'parameter_change'
  WHEN ${FIRST_MESSAGE_TYPE} LIKE '%SoftwareUpgrade%' THEN 'software_upgrade'
  WHEN ${FIRST_MESSAGE_TYPE} LIKE '/ibc.%' THEN 'ibc_client'
  WHEN ${FIRST_MESSAGE_TYPE} LIKE '/cosmwasm.%' THEN 'contract'
  ELSE 'other' END`;
