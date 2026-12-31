import type { ProposalVote, VoteOption } from "@/services/explorer-api/explorer-api.service";

export const VOTE_LABELS: Record<VoteOption, string> = { yes: "Yes", no: "No", no_with_veto: "No with veto", abstain: "Abstain" };

export type ValidatorVoteFilter = VoteOption | "none";

/** A split vote names the weight of each option, while a whole one would only repeat 100%. */
export function voteLabel(options: ProposalVote["options"]) {
  if (options.length === 1) return VOTE_LABELS[options[0].option];

  return options.map(({ option, weight }) => `${VOTE_LABELS[option]} ${Number((Number(weight) * 100).toFixed(2))}%`).join(" · ");
}

export function filterValidatorVotes<T extends { vote: Pick<ProposalVote, "options"> | null }>(votes: T[], filter: ValidatorVoteFilter | undefined) {
  if (filter === undefined) return votes;

  return votes.filter(({ vote }) => (filter === "none" ? !vote : vote?.options.some(({ option }) => option === filter)));
}
