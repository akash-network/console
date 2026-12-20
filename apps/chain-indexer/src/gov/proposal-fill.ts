import type { Proposals } from "@src/db/schema";
import type { ProposalStatus } from "@src/gov/gov-deriver";
import type { ChainProposal } from "@src/gov/gov-proposal-query";

export const ENDED_PROPOSAL_STATUSES: readonly ProposalStatus[] = ["passed", "rejected", "failed"];

export type StoredProposal = Pick<
  typeof Proposals.$inferSelect,
  "id" | "status" | "depositEndTime" | "votingStartTime" | "votingEndTime" | "finalTallyYes" | "finalTallyAbstain" | "finalTallyNo" | "finalTallyNoWithVeto"
>;

export type ProposalFill = Partial<Omit<StoredProposal, "id" | "status">>;

const TIME_FIELDS = ["depositEndTime", "votingStartTime", "votingEndTime"] as const;

/**
 * The columns of a stored proposal the chain's copy fills or corrects, or null when they already agree. A time the chain
 * no longer reports is kept, and the tally is taken only once the stored proposal has ended too, so a chain read taken
 * ahead of the sync never shows a final tally on a proposal the index still has in voting.
 */
export function proposalFill(stored: StoredProposal, chain: ChainProposal): ProposalFill | null {
  const fill: ProposalFill = {};

  for (const field of TIME_FIELDS) {
    const chainTime = chain[field];
    if (chainTime && chainTime.getTime() !== stored[field]?.getTime()) {
      fill[field] = chainTime;
    }
  }

  const tally = chain.finalTally;
  if (tally && ENDED_PROPOSAL_STATUSES.includes(stored.status) && !tallyMatches(stored, tally)) {
    fill.finalTallyYes = tally.yes;
    fill.finalTallyAbstain = tally.abstain;
    fill.finalTallyNo = tally.no;
    fill.finalTallyNoWithVeto = tally.noWithVeto;
  }

  return Object.keys(fill).length > 0 ? fill : null;
}

function tallyMatches(stored: StoredProposal, tally: NonNullable<ChainProposal["finalTally"]>): boolean {
  return (
    stored.finalTallyYes === tally.yes &&
    stored.finalTallyAbstain === tally.abstain &&
    stored.finalTallyNo === tally.no &&
    stored.finalTallyNoWithVeto === tally.noWithVeto
  );
}
