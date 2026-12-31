import { voteLabel } from "@/lib/proposalVotes/proposalVotes";
import { cn } from "@/lib/utils";
import type { ProposalVote, VoteOption } from "@/services/explorer-api/explorer-api.service";

const VOTE_COLORS: Record<VoteOption, string> = { yes: "bg-emerald-500", no: "bg-akash", no_with_veto: "bg-amber-500", abstain: "bg-faint" };

export function VoteLabel({ options }: Pick<ProposalVote, "options">) {
  return (
    <>
      <span className={cn("h-2 w-2 flex-none rounded-[2px]", VOTE_COLORS[options[0].option])} aria-hidden />
      {voteLabel(options)}
    </>
  );
}
