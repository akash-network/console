import type { ProposalDetail } from "@/services/explorer-api/explorer-api.service";

type Tally = NonNullable<ProposalDetail["finalTally"]>;
type VoteOption = keyof Tally;

export const VOTE_OPTION_LABELS: Record<VoteOption, string> = { yes: "Yes", no: "No", noWithVeto: "No with veto", abstain: "Abstain" };

const VOTE_OPTIONS = Object.keys(VOTE_OPTION_LABELS) as VoteOption[];

export interface VoteShare {
  option: VoteOption;
  uakt: number;
  percent: number;
}

export interface TallyCheck {
  percent: number;
  limitPercent: number;
  isMet: boolean;
}

export interface TallyChecks {
  turnout: TallyCheck | null;
  yes: TallyCheck;
  veto: TallyCheck;
}

export function toVoteShares(tally: Tally): VoteShare[] {
  const total = totalOf(tally);

  return VOTE_OPTIONS.map(option => ({ option, uakt: Number(tally[option]), percent: percentOf(Number(tally[option]), total) }));
}

/** The chain's own three tests, in which abstaining counts for the turnout and against a veto but not for the share of yes. */
export function toTallyChecks({
  finalTally,
  bondedTokens,
  tallyRules
}: Pick<ProposalDetail, "finalTally" | "bondedTokens" | "tallyRules">): TallyChecks | null {
  if (!finalTally || !tallyRules) return null;

  const total = totalOf(finalTally);
  const quorum = Number(tallyRules.quorum) * 100;
  const threshold = Number(tallyRules.threshold) * 100;
  const vetoThreshold = Number(tallyRules.vetoThreshold) * 100;
  const turnout = bondedTokens === null ? null : percentOf(total, Number(bondedTokens));
  const yes = percentOf(Number(finalTally.yes), total - Number(finalTally.abstain));
  const veto = percentOf(Number(finalTally.noWithVeto), total);

  return {
    turnout: turnout === null ? null : { percent: turnout, limitPercent: quorum, isMet: turnout >= quorum },
    yes: { percent: yes, limitPercent: threshold, isMet: yes > threshold },
    veto: { percent: veto, limitPercent: vetoThreshold, isMet: veto <= vetoThreshold }
  };
}

function totalOf(tally: Tally) {
  return VOTE_OPTIONS.reduce((total, option) => total + Number(tally[option]), 0);
}

function percentOf(part: number, total: number) {
  return total > 0 ? (part / total) * 100 : 0;
}
