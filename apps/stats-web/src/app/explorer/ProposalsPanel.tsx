"use client";
import { LoadError, Panel, PanelTitle } from "@/components/stats/Panel";
import { isOpenProposal, proposalStatusLabel, selectOpenThenLatestProposals } from "@/lib/proposals";
import { formatShortDate } from "@/lib/statsFormat/statsFormat";
import { cn } from "@/lib/utils";
import { useProposals } from "@/queries";

const PROPOSAL_LIMIT = 5;

export function ProposalsPanel() {
  const { data: proposals, isError, refetch } = useProposals();
  const openCount = proposals?.filter(isOpenProposal).length;

  return (
    <Panel className="flex flex-col px-5 py-5 sm:px-6">
      <div className="flex items-baseline justify-between gap-3 pb-2.5">
        <PanelTitle>Proposals</PanelTitle>
        {openCount !== undefined && <span className="font-mono text-[11px] text-faint">{openCount} open</span>}
      </div>
      {!proposals && isError && <LoadError subject="proposals" onRetry={() => refetch()} />}
      {!proposals &&
        !isError &&
        Array.from({ length: PROPOSAL_LIMIT }, (_, index) => <div key={index} className="my-1.5 h-5 animate-pulse rounded bg-nested" />)}
      {proposals && (
        <ul>
          {selectOpenThenLatestProposals(proposals, PROPOSAL_LIMIT).map(proposal => (
            <li key={proposal.id} className="grid grid-cols-[40px_minmax(0,1fr)_72px_56px] items-center gap-2.5 border-b border-muted py-2 text-xs">
              <span className="font-mono text-muted-foreground">#{proposal.id}</span>
              <span className="truncate" title={proposal.title}>
                {proposal.title}
              </span>
              <span className={cn("text-right font-medium", isOpenProposal(proposal) ? "text-akash" : "text-muted-foreground")}>
                {proposalStatusLabel(proposal.status)}
              </span>
              <span className="text-right font-mono text-[11px] text-faint">{formatShortDate(new Date(proposal.submitTime).getTime())}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
