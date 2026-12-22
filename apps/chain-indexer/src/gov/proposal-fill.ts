import type { Proposals } from "@src/db/schema";
import type { ProposalStatus } from "@src/gov/gov-deriver";
import type { ChainProposal, ProposalTally } from "@src/gov/gov-proposal-query";

export const ENDED_PROPOSAL_STATUSES: readonly ProposalStatus[] = ["passed", "rejected", "failed"];

export type StoredProposal = Pick<
  typeof Proposals.$inferSelect,
  | "id"
  | "status"
  | "expedited"
  | "failedReason"
  | "depositEndTime"
  | "votingStartTime"
  | "votingEndTime"
  | "finalTallyYes"
  | "finalTallyAbstain"
  | "finalTallyNo"
  | "finalTallyNoWithVeto"
> & { hasMessages: boolean };

export type ProposalFill = Partial<Omit<typeof Proposals.$inferInsert, "id" | "status">>;

const TIME_FIELDS = ["depositEndTime", "votingStartTime", "votingEndTime"] as const;

/**
 * The columns of a stored proposal the chain's copy fills or corrects, or null when they already agree. A time the chain
 * no longer reports is kept, and the tally and failure reason are taken only once the stored proposal has ended too, so a
 * chain read taken ahead of the sync never shows either on a proposal the index still has in voting. The content is filled for a
 * proposal whose transaction was too large to decode.
 */
export function proposalFill(stored: StoredProposal, chain: ChainProposal): ProposalFill | null {
  const fill: ProposalFill = {};

  for (const field of TIME_FIELDS) {
    const chainTime = chain[field];
    if (chainTime && chainTime.getTime() !== stored[field]?.getTime()) {
      fill[field] = chainTime;
    }
  }

  if (chain.expedited !== stored.expedited) {
    fill.expedited = chain.expedited;
  }
  if (chain.failedReason && ENDED_PROPOSAL_STATUSES.includes(stored.status) && chain.failedReason !== stored.failedReason) {
    fill.failedReason = chain.failedReason;
  }

  if (!stored.hasMessages) {
    Object.assign(fill, { title: chain.title, summary: chain.summary, metadata: chain.metadata, messages: chain.messages } satisfies ProposalFill);
  }

  const tally = chain.finalTally;
  if (tally && ENDED_PROPOSAL_STATUSES.includes(stored.status) && !tallyMatches(stored, tally)) {
    Object.assign(fill, tallyColumns(tally));
  }

  return Object.keys(fill).length > 0 ? fill : null;
}

/** The row of a proposal the chain carried over in its genesis, or null when its status is unknown. */
export function genesisProposalRow(chain: ChainProposal): typeof Proposals.$inferInsert | null {
  if (!chain.status) return null;

  const { finalTally, totalDeposit, status, ...proposal } = chain;
  return { ...proposal, status, totalDeposit: totalDeposit.length > 0 ? totalDeposit : null, ...(finalTally && tallyColumns(finalTally)) };
}

function tallyColumns({ yes, abstain, no, noWithVeto }: ProposalTally) {
  return { finalTallyYes: yes, finalTallyAbstain: abstain, finalTallyNo: no, finalTallyNoWithVeto: noWithVeto };
}

function tallyMatches(stored: StoredProposal, tally: NonNullable<ChainProposal["finalTally"]>): boolean {
  return (
    stored.finalTallyYes === tally.yes &&
    stored.finalTallyAbstain === tally.abstain &&
    stored.finalTallyNo === tally.no &&
    stored.finalTallyNoWithVeto === tally.noWithVeto
  );
}
