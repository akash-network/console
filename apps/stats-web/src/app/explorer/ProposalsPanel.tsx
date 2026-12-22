"use client";
import { ProposalStatusLabel } from "@/app/proposals/ProposalStatusLabel";
import { Link } from "@/components/Link/Link";
import { LoadError, Panel, PanelTitle } from "@/components/stats/Panel";
import { proposalTitle } from "@/lib/proposals";
import { formatShortDate } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { useProposals } from "@/queries";

const PROPOSAL_LIMIT = 5;

export function ProposalsPanel() {
  const { data, isError, refetch } = useProposals({ limit: PROPOSAL_LIMIT });

  return (
    <Panel className="flex flex-col px-5 py-5 sm:px-6">
      <div className="flex items-baseline justify-between gap-3 pb-2.5">
        <PanelTitle>Proposals</PanelTitle>
        <div className="flex items-baseline gap-3">
          {data && <span className="font-mono text-[11px] text-faint">{data.statusCounts.voting_period} in voting</span>}
          <Link href={UrlService.proposals()} className="text-xs font-medium text-muted-foreground hover:text-akash hover:no-underline">
            All proposals →
          </Link>
        </div>
      </div>
      {!data && isError && <LoadError subject="proposals" onRetry={() => refetch()} />}
      {!data && !isError && Array.from({ length: PROPOSAL_LIMIT }, (_, index) => <div key={index} className="my-1.5 h-5 animate-pulse rounded bg-nested" />)}
      {data && (
        <ul>
          {data.proposals.map(proposal => (
            <li key={proposal.id} className="grid grid-cols-[40px_minmax(0,1fr)_116px_56px] items-center gap-2.5 border-b border-muted py-2 text-xs">
              <span className="font-mono text-muted-foreground">#{proposal.id}</span>
              <Link
                href={UrlService.proposal(proposal.id)}
                className="truncate text-foreground hover:text-akash hover:no-underline"
                title={proposalTitle(proposal)}
              >
                {proposalTitle(proposal)}
              </Link>
              <ProposalStatusLabel status={proposal.status} />
              <span className="text-right font-mono text-[11px] text-faint">
                {proposal.submitTime && formatShortDate(new Date(proposal.submitTime).getTime())}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
