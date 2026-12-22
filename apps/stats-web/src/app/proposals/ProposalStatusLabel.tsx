import { isOpenProposal, PROPOSAL_STATUS_LABELS } from "@/lib/proposals";
import { cn } from "@/lib/utils";
import type { ProposalStatus } from "@/services/explorer-api/explorer-api.service";

const DOT_COLORS: Record<ProposalStatus, string> = {
  voting_period: "bg-akash",
  deposit_period: "bg-amber-500",
  passed: "bg-emerald-500",
  rejected: "bg-muted-foreground",
  failed: "bg-muted-foreground",
  deposit_not_met: "bg-faint"
};

export function ProposalStatusLabel({ status }: { status: ProposalStatus }) {
  return (
    <span
      className={cn(
        "flex items-center gap-1.5 whitespace-nowrap text-xs",
        isOpenProposal({ status }) ? "font-medium text-foreground" : "text-muted-foreground"
      )}
    >
      <span className={cn("h-1.5 w-1.5 flex-none rounded-full", DOT_COLORS[status])} aria-hidden />
      {PROPOSAL_STATUS_LABELS[status]}
    </span>
  );
}
