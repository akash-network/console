"use client";
import type { ReactNode } from "react";
import { useState } from "react";

import { Link } from "@/components/Link/Link";
import { LoadError, Panel } from "@/components/stats/Panel";
import type { ValidatorVoteFilter } from "@/lib/proposalVotes/proposalVotes";
import { filterValidatorVotes, VOTE_LABELS, voteLabel } from "@/lib/proposalVotes/proposalVotes";
import { EMPTY_VALUE, formatAddress, formatCompact, formatDateTime, formatHash } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { cn } from "@/lib/utils";
import { useProposalValidatorVotes, useProposalVotes } from "@/queries";
import type { ProposalVote, VoteOption } from "@/services/explorer-api/explorer-api.service";

const UAKT_PER_AKT = 1_000_000;
const VOTE_COLORS: Record<VoteOption, string> = { yes: "bg-emerald-500", no: "bg-akash", no_with_veto: "bg-amber-500", abstain: "bg-faint" };
const VALIDATOR_COLUMNS = "grid grid-cols-[minmax(0,1fr)_minmax(0,auto)] gap-x-3 gap-y-1 md:gap-x-5 md:grid-cols-[minmax(0,1fr)_110px_170px_170px_110px]";
const ACCOUNT_COLUMNS = "grid grid-cols-[minmax(0,1fr)_minmax(0,auto)] gap-x-3 gap-y-1 md:gap-x-5 md:grid-cols-[minmax(0,1fr)_170px_170px_110px]";
const OPTION_FILTERS = Object.entries(VOTE_LABELS) as Array<[VoteOption, string]>;
const VOTERS = { validators: "Validators", accounts: "All accounts" };

type Voters = keyof typeof VOTERS;

export function ProposalVotesPanel({ proposalId, isOpen }: { proposalId: number; isOpen: boolean }) {
  const [voters, setVoters] = useState<Voters>("validators");
  const [filter, setFilter] = useState<ValidatorVoteFilter>();
  const filters: Array<[ValidatorVoteFilter | undefined, string]> = [
    [undefined, "All"],
    ...OPTION_FILTERS,
    ...(voters === "validators" ? [["none", isOpen ? "Not yet" : "Did not vote"] as [ValidatorVoteFilter, string]] : [])
  ];

  function showVoters(nextVoters: Voters) {
    setVoters(nextVoters);
    setFilter(undefined);
  }

  return (
    <Panel label="Votes" className="flex flex-col gap-4 px-4 py-5 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Voters" className="flex rounded-md border p-0.5">
          {(Object.keys(VOTERS) as Voters[]).map(option => (
            <button
              key={option}
              type="button"
              aria-pressed={voters === option}
              onClick={() => showVoters(option)}
              className={cn(
                "rounded px-3 py-1.5 text-xs font-medium",
                voters === option ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground"
              )}
            >
              {VOTERS[option]}
            </button>
          ))}
        </div>
        <div role="group" aria-label="Vote" className="flex flex-wrap gap-1.5">
          {filters.map(([option, label]) => (
            <button
              key={label}
              type="button"
              aria-pressed={filter === option}
              onClick={() => setFilter(option)}
              className={cn(
                "rounded-full border px-2.5 py-1.5 text-[11px] font-medium leading-none",
                filter === option ? "border-border-strong bg-muted text-foreground" : "text-muted-foreground hover:text-foreground"
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {voters === "validators" ? (
        <ValidatorVotes proposalId={proposalId} isOpen={isOpen} filter={filter} />
      ) : (
        <AccountVotes proposalId={proposalId} isOpen={isOpen} option={filter === "none" ? undefined : filter} />
      )}
    </Panel>
  );
}

function ValidatorVotes({ proposalId, isOpen, filter }: { proposalId: number; isOpen: boolean; filter: ValidatorVoteFilter | undefined }) {
  const { data, isError, refetch } = useProposalValidatorVotes({ id: proposalId, isOpen });

  if (!data) return isError ? <LoadError subject="votes" onRetry={() => refetch()} /> : <LoadingRows />;

  const votes = filterValidatorVotes(data, filter);

  return (
    <VotesTable columnsClassName={VALIDATOR_COLUMNS} headings={["Validator", "Power now", "Vote", "Time", "Transaction"]} isEmpty={votes.length === 0}>
      {votes.map(({ operatorAddress, moniker, tokens, vote }) => (
        <div key={operatorAddress} role="row" className={cn(VALIDATOR_COLUMNS, "items-center border-b border-muted py-2.5 text-xs")}>
          <span role="cell" className="truncate text-[13px] font-medium">
            <Link href={UrlService.validator(operatorAddress)} className="text-foreground hover:text-akash hover:no-underline">
              {moniker || formatAddress(operatorAddress)}
            </Link>
          </span>
          <span role="cell" className="order-3 font-mono text-faint md:order-none md:text-right md:text-foreground">
            {tokens === null ? EMPTY_VALUE : `${formatCompact(Number(tokens) / UAKT_PER_AKT)} AKT`}
          </span>
          <VoteCells vote={vote} noVoteLabel={isOpen ? "Not yet" : "Did not vote"} />
        </div>
      ))}
    </VotesTable>
  );
}

function AccountVotes({ proposalId, isOpen, option }: { proposalId: number; isOpen: boolean; option: VoteOption | undefined }) {
  const { data, isError, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } = useProposalVotes({ id: proposalId, option, isOpen });

  if (!data) return isError ? <LoadError subject="votes" onRetry={() => refetch()} /> : <LoadingRows />;

  const votes = data.pages.flatMap(page => page.votes);

  return (
    <>
      <VotesTable columnsClassName={ACCOUNT_COLUMNS} headings={["Account", "Vote", "Time", "Transaction"]} isEmpty={votes.length === 0}>
        {votes.map(vote => (
          <div key={vote.voter} role="row" className={cn(ACCOUNT_COLUMNS, "items-center border-b border-muted py-2.5 text-xs")}>
            <span role="cell" className="truncate font-mono">
              <Link href={UrlService.address(vote.voter)} title={vote.voter}>
                {formatAddress(vote.voter)}
              </Link>
            </span>
            <VoteCells vote={vote} />
          </div>
        ))}
      </VotesTable>
      {hasNextPage && (
        <button
          type="button"
          disabled={isFetchingNextPage}
          onClick={() => fetchNextPage()}
          className="self-center rounded-md border px-3 py-2 text-xs font-medium hover:border-border-strong hover:bg-nested disabled:opacity-60"
        >
          {isFetchingNextPage ? "Loading…" : "Show more"}
        </button>
      )}
    </>
  );
}

function VotesTable({
  columnsClassName,
  headings,
  isEmpty,
  children
}: {
  columnsClassName: string;
  headings: string[];
  isEmpty: boolean;
  children: ReactNode;
}) {
  return (
    <div role="table" aria-label="Votes">
      <div
        role="row"
        className={cn(columnsClassName, "border-b pb-2.5 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.1em] text-faint max-md:hidden")}
      >
        {headings.map(heading => (
          <span key={heading} role="columnheader" className={cn(heading === "Power now" && "text-right", heading === "Transaction" && "text-right")}>
            {heading}
          </span>
        ))}
      </div>
      {isEmpty ? <p className="py-10 text-center text-sm text-muted-foreground">No vote matches this filter.</p> : children}
    </div>
  );
}

function VoteCells({ vote, noVoteLabel }: { vote: Omit<ProposalVote, "voter"> | null; noVoteLabel?: string }) {
  return (
    <>
      <span role="cell" className="flex items-center gap-1.5 max-md:justify-end">
        {vote ? (
          <>
            <span className={cn("h-2 w-2 flex-none rounded-[2px]", VOTE_COLORS[vote.options[0].option])} aria-hidden />
            {voteLabel(vote.options)}
          </>
        ) : (
          <span className="text-faint">{noVoteLabel}</span>
        )}
      </span>
      <span role="cell" className="font-mono text-faint max-md:hidden">
        {vote?.datetime ? formatDateTime(new Date(vote.datetime).getTime()) : EMPTY_VALUE}
      </span>
      <span role="cell" className="order-4 text-right font-mono md:order-none">
        {vote?.txHash ? (
          <Link href={UrlService.transaction(vote.txHash)}>{formatHash(vote.txHash)}</Link>
        ) : (
          <span className="max-md:hidden">{EMPTY_VALUE}</span>
        )}
      </span>
    </>
  );
}

function LoadingRows() {
  return (
    <div aria-busy aria-label="Loading votes">
      {Array.from({ length: 10 }, (_, index) => (
        <div key={index} className="my-2 h-6 animate-pulse rounded bg-nested" />
      ))}
    </div>
  );
}
