"use client";
import { useState } from "react";

import { ProposalStatusLabel } from "../../proposals/ProposalStatusLabel";

import { Link } from "@/components/Link/Link";
import { LoadError, Panel, PanelTitle } from "@/components/stats/Panel";
import { VoteLabel } from "@/components/VoteLabel";
import { isOpenProposal, proposalTitle } from "@/lib/proposals";
import type { ValidatorVoteFilter } from "@/lib/proposalVotes/proposalVotes";
import { filterValidatorVotes, VOTE_LABELS } from "@/lib/proposalVotes/proposalVotes";
import { EMPTY_VALUE, formatLongDate, formatNumber } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { cn } from "@/lib/utils";
import { useValidatorProposalVotes } from "@/queries";

const COLUMNS = "grid grid-cols-[36px_minmax(0,1fr)_112px] gap-x-3 md:grid-cols-[44px_minmax(0,1fr)_120px_130px_110px] md:gap-x-5";
const PAGE_SIZE = 25;
const FILTERS: Array<[ValidatorVoteFilter | undefined, string]> = [
  [undefined, "All"],
  ...(Object.entries(VOTE_LABELS) as Array<[ValidatorVoteFilter, string]>),
  ["none", "Did not vote"]
];

export function ValidatorVotesPanel({ operatorAddress }: { operatorAddress: string }) {
  const { data, isError, refetch } = useValidatorProposalVotes(operatorAddress);
  const [filter, setFilter] = useState<ValidatorVoteFilter>();
  const [shownCount, setShownCount] = useState(PAGE_SIZE);
  const proposals = data && filterValidatorVotes(data.proposals, filter);

  function filterBy(option: ValidatorVoteFilter | undefined) {
    setFilter(option);
    setShownCount(PAGE_SIZE);
  }

  return (
    <Panel label="Votes" className="flex flex-col gap-4 px-5 py-5 sm:px-6">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <PanelTitle>Votes</PanelTitle>
        {data && (
          <span className="text-xs text-muted-foreground">
            Voted on {formatNumber(data.cast)} of the {formatNumber(data.possible)} proposals decided since{" "}
            {data.createdTime ? `it was created on ${formatLongDate(new Date(data.createdTime).getTime())}` : "the chain started"}.
          </span>
        )}
      </div>

      <div role="group" aria-label="Vote" className="flex flex-wrap gap-1.5">
        {FILTERS.map(([option, label]) => (
          <button
            key={label}
            type="button"
            aria-pressed={filter === option}
            onClick={() => filterBy(option)}
            className={cn(
              "rounded-full border px-2.5 py-1.5 text-[11px] font-medium leading-none",
              filter === option ? "border-border-strong bg-muted text-foreground" : "text-muted-foreground hover:text-foreground"
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {!proposals && isError && <LoadError subject="votes" onRetry={() => refetch()} />}
      {!proposals && !isError && <div aria-busy aria-label="Loading votes" className="h-80 animate-pulse rounded bg-nested" />}

      {proposals && (
        <div role="table" aria-label="Votes">
          <div role="row" className={cn(COLUMNS, "border-b pb-2.5 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.1em] text-faint")}>
            <span role="columnheader">No.</span>
            <span role="columnheader">Proposal</span>
            <span role="columnheader">Vote</span>
            <span role="columnheader" className="max-md:hidden">
              Result
            </span>
            <span role="columnheader" className="text-right max-md:hidden">
              Voting ended
            </span>
          </div>
          {proposals.length === 0 && <p className="py-10 text-center text-sm text-muted-foreground">No vote matches this filter.</p>}
          {proposals.slice(0, shownCount).map(proposal => (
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
                {proposal.vote ? (
                  <VoteLabel options={proposal.vote.options} />
                ) : (
                  <span className="text-faint">{isOpenProposal(proposal) ? "Not yet" : "Did not vote"}</span>
                )}
              </span>
              <span role="cell" className="max-md:hidden">
                <ProposalStatusLabel status={proposal.status} />
              </span>
              <span role="cell" className="text-right font-mono text-faint max-md:hidden">
                {isOpenProposal(proposal) || !proposal.votingEndTime ? EMPTY_VALUE : formatLongDate(new Date(proposal.votingEndTime).getTime())}
              </span>
            </div>
          ))}
        </div>
      )}

      {proposals && proposals.length > shownCount && (
        <button
          type="button"
          onClick={() => setShownCount(count => count + PAGE_SIZE)}
          className="self-center rounded-md border px-3 py-2 text-xs font-medium hover:border-border-strong hover:bg-nested"
        >
          Show more
        </button>
      )}
    </Panel>
  );
}
