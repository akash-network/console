"use client";
import { useNow } from "@/hooks/useNow";
import { formatAgo, formatCompact, formatDuration } from "@/lib/statsFormat/statsFormat";
import type { ProposalDetail } from "@/services/explorer-api/explorer-api.service";

const UAKT_PER_AKT = 1_000_000;

interface Props {
  liveTally: NonNullable<ProposalDetail["liveTally"]>;
  votingEndTime: string | null;
  missingUakt: number;
}

export function LiveTallyNote({ liveTally, votingEndTime, missingUakt }: Props) {
  const now = useNow(1000);
  return (
    <div role="note" className="flex flex-wrap justify-between gap-x-6 gap-y-1.5 text-xs text-muted-foreground">
      <span>
        {toStageText(votingEndTime, now)}
        {missingUakt > 0 && ` ${formatCompact(missingUakt / UAKT_PER_AKT)} AKT more has to vote to reach the quorum.`}
      </span>
      <span className="text-faint">Updated {formatAgo(new Date(liveTally.time).getTime(), now)}</span>
    </div>
  );
}

function toStageText(votingEndTime: string | null, now: number) {
  if (!votingEndTime) return "Voting is open.";

  const secondsLeft = (new Date(votingEndTime).getTime() - now) / 1000;
  return secondsLeft > 0 ? `Voting ends in ${formatDuration(secondsLeft)}.` : "Voting has ended. The final result is on its way.";
}
