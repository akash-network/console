"use client";
import { useRouter, useSearchParams } from "next/navigation";

import { ProposalStatusLabel } from "./ProposalStatusLabel";

import { Link } from "@/components/Link/Link";
import { LoadError, Panel } from "@/components/stats/Panel";
import type { ProposalFilters } from "@/lib/proposals";
import { isOpenProposal, parseProposalFilters, PROPOSAL_KIND_LABELS, PROPOSAL_STATUS_LABELS, proposalEndTime, proposalTitle } from "@/lib/proposals";
import { EMPTY_VALUE, formatLongDate, formatNumber } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { cn } from "@/lib/utils";
import { useProposals } from "@/queries";
import type { ProposalKind, ProposalStatus } from "@/services/explorer-api/explorer-api.service";

const PAGE_SIZE = 25;
const PROPOSAL_COLUMNS = "grid grid-cols-[44px_minmax(0,1fr)_116px] gap-3 md:grid-cols-[56px_minmax(0,1fr)_140px_130px_120px]";
const PAGE_LINK_CLASS =
  "rounded-md border px-3 py-2 text-xs font-medium text-foreground hover:border-border-strong hover:bg-nested hover:text-foreground hover:no-underline";

export function ProposalsTable() {
  const router = useRouter();
  const filters = parseProposalFilters(useSearchParams());
  const { data, isError, isPlaceholderData, refetch } = useProposals({ ...filters, limit: PAGE_SIZE });
  const statusOptions: Array<{ status: ProposalStatus | undefined; label: string; count: number | undefined }> = [
    { status: undefined, label: "All", count: data && Object.values(data.statusCounts).reduce((sum, count) => sum + count, 0) },
    ...toOptions(PROPOSAL_STATUS_LABELS).map(([status, label]) => ({ status, label, count: data?.statusCounts[status] }))
  ];

  return (
    <div className="flex flex-col gap-4 pt-7">
      <h1 className="text-2xl font-semibold leading-tight tracking-[-0.025em]">Proposals</h1>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Proposal status" className="flex flex-wrap gap-2">
          {statusOptions.map(({ status, label, count }) => {
            const isSelected = filters.status === status;

            return (
              <Link
                key={label}
                href={UrlService.proposals({ status, kind: filters.kind })}
                aria-current={isSelected ? "true" : undefined}
                className={cn(
                  "rounded-full border px-3 py-[7px] text-xs font-medium leading-none transition-colors hover:text-foreground hover:no-underline",
                  isSelected ? "border-border-strong bg-muted text-foreground" : "text-muted-foreground"
                )}
              >
                {label} <span className="font-mono text-[11px] text-faint">{formatNumber(count)}</span>
              </Link>
            );
          })}
        </nav>

        <select
          aria-label="Proposal type"
          value={filters.kind ?? ""}
          onChange={event => router.push(UrlService.proposals({ status: filters.status, kind: (event.target.value || undefined) as ProposalKind | undefined }))}
          className="h-8 rounded-md border bg-card px-2.5 text-xs font-medium text-foreground outline-none focus:border-akash focus:ring-[3px] focus:ring-akash/20"
        >
          <option value="">All types</option>
          {toOptions(PROPOSAL_KIND_LABELS).map(([kind, label]) => (
            <option key={kind} value={kind}>
              {label}
            </option>
          ))}
        </select>
      </div>

      <Panel className="px-4 pb-4 pt-2 sm:px-6">
        <div role="table" aria-label="Proposals" aria-busy={isPlaceholderData} className={cn(isPlaceholderData && "opacity-60")}>
          <div
            role="row"
            className={cn(PROPOSAL_COLUMNS, "border-b pb-2.5 pt-3.5 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.1em] text-faint")}
          >
            <span role="columnheader">No.</span>
            <span role="columnheader">Title</span>
            <span role="columnheader" className="hidden md:block">
              Type
            </span>
            <span role="columnheader">Status</span>
            <span role="columnheader" className="hidden text-right md:block">
              Ended
            </span>
          </div>

          {!data && isError && <LoadError subject="proposals" onRetry={() => refetch()} />}
          {!data && !isError && Array.from({ length: 12 }, (_, index) => <div key={index} className="my-2 h-7 animate-pulse rounded bg-nested" />)}
          {data?.proposals.length === 0 && <p className="py-10 text-center text-sm text-muted-foreground">No proposal matches these filters.</p>}
          {data?.proposals.map(proposal => {
            const endTime = proposalEndTime(proposal);

            return (
              <div key={proposal.id} role="row" className={cn(PROPOSAL_COLUMNS, "items-center border-b border-muted py-3 leading-tight")}>
                <span role="cell" className="font-mono text-xs text-muted-foreground">
                  {proposal.id}
                </span>
                <span role="cell" className="line-clamp-2 text-[13px] font-medium md:line-clamp-1" title={proposalTitle(proposal)}>
                  <Link href={UrlService.proposal(proposal.id)} className="text-foreground hover:text-akash hover:no-underline">
                    {proposalTitle(proposal)}
                  </Link>
                </span>
                <span role="cell" className="hidden text-xs text-muted-foreground md:block">
                  {PROPOSAL_KIND_LABELS[proposal.kind]}
                </span>
                <span role="cell">
                  <ProposalStatusLabel status={proposal.status} />
                </span>
                <span role="cell" className="hidden text-right font-mono text-xs text-faint md:block">
                  {endTime === undefined ? EMPTY_VALUE : `${isOpenProposal(proposal) ? "Ends " : ""}${formatLongDate(endTime)}`}
                </span>
              </div>
            );
          })}
        </div>
      </Panel>

      <PageLinks filters={filters} nextCursor={data?.nextCursor ?? null} />
    </div>
  );
}

function PageLinks({ filters, nextCursor }: { filters: ProposalFilters; nextCursor: number | null }) {
  if (!filters.before && nextCursor === null) return null;

  return (
    <nav aria-label="Pages" className="flex justify-end gap-2">
      {filters.before && (
        <Link href={UrlService.proposals({ ...filters, before: undefined })} className={PAGE_LINK_CLASS}>
          ← Newest
        </Link>
      )}
      {nextCursor !== null && (
        <Link href={UrlService.proposals({ ...filters, before: nextCursor })} className={PAGE_LINK_CLASS}>
          Older →
        </Link>
      )}
    </nav>
  );
}

function toOptions<T extends string>(labels: Record<T, string>) {
  return Object.entries(labels) as Array<[T, string]>;
}
