"use client";
import { useState } from "react";

import { ProposalStatusLabel } from "../../proposals/ProposalStatusLabel";

import { Link } from "@/components/Link/Link";
import { LoadError, Panel, PanelTitle } from "@/components/stats/Panel";
import { ShowMoreButton } from "@/components/stats/ShowMoreButton";
import { VoteLabel } from "@/components/VoteLabel";
import { proposalTitle } from "@/lib/proposals";
import { EMPTY_VALUE, formatLongDate } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { cn } from "@/lib/utils";
import { useAddressProposalVotes } from "@/queries";

const ROWS_PER_PAGE = 5;
const COLUMNS = "grid grid-cols-[36px_minmax(0,1fr)_112px] gap-x-3 md:grid-cols-[44px_minmax(0,1fr)_120px_130px_110px] md:gap-x-5";

export function AddressVotesPanel({ address }: { address: string }) {
  const { data: votes, isError, refetch } = useAddressProposalVotes(address);
  const [shownCount, setShownCount] = useState(ROWS_PER_PAGE);

  if (votes?.length === 0 || (!votes && !isError)) return null;

  return (
    <Panel label="Votes" className="flex flex-col gap-4 px-5 py-5 sm:px-6">
      <PanelTitle>Votes</PanelTitle>
      {!votes && <LoadError subject="votes" onRetry={() => refetch()} />}
      {votes && (
        <div role="table" aria-label="Votes">
          <div role="row" className={cn(COLUMNS, "border-b pb-2.5 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.1em] text-faint")}>
            <span role="columnheader">No.</span>
            <span role="columnheader">Proposal</span>
            <span role="columnheader">Vote</span>
            <span role="columnheader" className="max-md:hidden">
              Result
            </span>
            <span role="columnheader" className="text-right max-md:hidden">
              Voted
            </span>
          </div>
          {votes.slice(0, shownCount).map(proposal => (
            <div key={proposal.id} role="row" className={cn(COLUMNS, "items-center border-b border-muted py-2.5 text-xs leading-tight")}>
              <span role="cell" className="font-mono text-muted-foreground">
                {proposal.id}
              </span>
              <span role="cell" title={proposalTitle(proposal)} className="line-clamp-2 text-[13px] font-medium md:line-clamp-1">
                <Link href={UrlService.proposal(proposal.id)} className="text-foreground hover:text-akash hover:no-underline">
                  {proposalTitle(proposal)}
                </Link>
              </span>
              <span role="cell" className="flex items-center gap-1.5">
                <VoteLabel options={proposal.vote.options} />
              </span>
              <span role="cell" className="max-md:hidden">
                <ProposalStatusLabel status={proposal.status} />
              </span>
              <span role="cell" className="text-right font-mono text-faint max-md:hidden">
                {proposal.vote.datetime ? formatLongDate(Date.parse(proposal.vote.datetime)) : EMPTY_VALUE}
              </span>
            </div>
          ))}
        </div>
      )}
      {votes && votes.length > shownCount && <ShowMoreButton subject="votes" onClick={() => setShownCount(count => count + ROWS_PER_PAGE * 5)} />}
    </Panel>
  );
}
