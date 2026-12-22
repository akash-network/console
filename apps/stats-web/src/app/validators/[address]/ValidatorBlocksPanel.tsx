"use client";
import { Link } from "@/components/Link/Link";
import { LoadError, Panel, PanelTitle } from "@/components/stats/Panel";
import { formatAgo, formatDateTime, formatHash, formatNumber } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { cn } from "@/lib/utils";
import { useValidatorBlocks } from "@/queries";

const COLUMNS = "grid grid-cols-[96px_minmax(0,1fr)_56px] gap-x-3 sm:grid-cols-[110px_minmax(0,1fr)_120px_100px] sm:gap-x-5";

function BlockTime({ time }: { time: number }) {
  return (
    <>
      <span className="max-sm:hidden">{formatDateTime(time)}</span>
      <span title={formatDateTime(time)} className="sm:hidden">
        {formatAgo(time)}
      </span>
    </>
  );
}

export function ValidatorBlocksPanel({ operatorAddress }: { operatorAddress: string }) {
  const { data, isError, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } = useValidatorBlocks(operatorAddress);
  const blocks = data?.pages.flatMap(page => page.blocks);

  return (
    <Panel label="Proposed blocks" className="flex flex-col gap-3 px-5 py-5 sm:px-6">
      <PanelTitle>Proposed blocks</PanelTitle>

      {!blocks && isError && <LoadError subject="proposed blocks" onRetry={() => refetch()} />}
      {!blocks && !isError && <div aria-busy aria-label="Loading proposed blocks" className="h-60 animate-pulse rounded bg-nested" />}
      {blocks?.length === 0 && <p className="text-sm text-muted-foreground">This validator has not proposed a block.</p>}

      {blocks && blocks.length > 0 && (
        <div role="table" aria-label="Proposed blocks">
          <div role="row" className={cn(COLUMNS, "border-b pb-2.5 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.1em] text-faint")}>
            <span role="columnheader">Block</span>
            <span role="columnheader">Time</span>
            <span role="columnheader" className="max-sm:hidden">
              Hash
            </span>
            <span role="columnheader" className="text-right">
              <span className="sm:hidden">Txs</span>
              <span className="max-sm:hidden">Transactions</span>
            </span>
          </div>
          {blocks.map(({ height, datetime, hash, transactionCount }) => (
            <div key={height} role="row" className={cn(COLUMNS, "border-b border-muted py-2.5 font-mono text-xs")}>
              <span role="cell">
                <Link href={UrlService.block(height)}>{formatNumber(height)}</Link>
              </span>
              <span role="cell" className="truncate text-muted-foreground">
                <BlockTime time={new Date(datetime).getTime()} />
              </span>
              <span role="cell" title={hash} className="text-faint max-sm:hidden">
                {formatHash(hash)}
              </span>
              <span role="cell" className="text-right tabular-nums">
                {formatNumber(transactionCount)}
              </span>
            </div>
          ))}
        </div>
      )}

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
    </Panel>
  );
}
