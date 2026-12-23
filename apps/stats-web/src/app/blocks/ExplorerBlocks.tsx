"use client";
import { useState } from "react";

import { GoToBlockForm } from "./GoToBlockForm";

import { Link } from "@/components/Link/Link";
import { LoadError, Panel, StatCard } from "@/components/stats/Panel";
import { ValidatorName } from "@/components/ValidatorName";
import { useNow } from "@/hooks/useNow";
import { BLOCKS_PER_PAGE, newerPageBefore, olderPageBefore } from "@/lib/blockPages/blockPages";
import { EMPTY_VALUE, formatAgo, formatDateTime, formatHash, formatNumber } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { cn } from "@/lib/utils";
import { useBlockStats, useExplorerBlocks } from "@/queries";
import type { ListedBlock } from "@/services/explorer-api/explorer-api.service";

const COLUMNS = "grid grid-cols-[88px_minmax(0,1fr)_40px_64px] gap-x-3 sm:grid-cols-[110px_minmax(0,1fr)_120px_60px_170px] sm:gap-x-5";
const PAGER_LINK = "rounded-md border bg-nested px-3 py-2 text-xs font-medium leading-none text-muted-foreground hover:text-foreground hover:no-underline";

export function ExplorerBlocks({ before }: { before: number | undefined }) {
  const now = useNow(1000);
  const [isFollowing, setIsFollowing] = useState(true);
  const isNewestPage = before === undefined;
  const { data: blocks, isError, isPlaceholderData, refetch } = useExplorerBlocks({ before, isLive: isNewestPage && isFollowing });
  const { data: stats } = useBlockStats();
  const latestHeight = Math.max(stats?.latestHeight ?? 0, (isNewestPage && blocks?.[0]?.height) || 0) || undefined;
  const olderBefore = blocks && !isPlaceholderData ? olderPageBefore(blocks) : undefined;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <h1 className="text-2xl font-semibold leading-tight tracking-[-0.025em]">Blocks</h1>
        <GoToBlockForm />
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Latest block" value={formatNumber(latestHeight)} />
        <StatCard label="Blocks, 24h" value={formatNumber(stats?.blockCount)} />
        <StatCard label="Transactions, 24h" value={formatNumber(stats?.transactionCount)} />
        <StatCard
          label="Avg block time, 24h"
          value={typeof stats?.averageBlockSeconds === "number" ? `${stats.averageBlockSeconds.toFixed(2)}s` : EMPTY_VALUE}
        />
      </div>

      <Panel label="Blocks" className="px-4 pb-4 pt-4 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3">
          {isNewestPage ? (
            <button
              type="button"
              aria-pressed={isFollowing}
              onClick={() => setIsFollowing(!isFollowing)}
              className={cn(
                "flex items-center gap-2 rounded-md border bg-nested px-3 py-2 text-xs font-medium leading-none",
                !isFollowing && "text-muted-foreground"
              )}
            >
              <span className={cn("h-2 w-2 rounded-full", isFollowing ? "bg-emerald-500" : "bg-muted-foreground")} aria-hidden />
              Follow new blocks
            </button>
          ) : (
            <span className="font-mono text-xs text-muted-foreground">Below block {formatNumber(before)}</span>
          )}
          <nav aria-label="Pages of blocks" className="flex gap-2">
            {!isNewestPage && (
              <Link href={UrlService.blocks()} className={PAGER_LINK}>
                Latest
              </Link>
            )}
            {!isNewestPage && latestHeight !== undefined && (
              <Link href={UrlService.blocks({ before: newerPageBefore(before, latestHeight) })} className={PAGER_LINK}>
                Newer
              </Link>
            )}
            {olderBefore !== undefined && (
              <Link href={UrlService.blocks({ before: olderBefore })} className={PAGER_LINK}>
                Older
              </Link>
            )}
          </nav>
        </div>

        {!blocks && isError && <LoadError subject="blocks" onRetry={() => refetch()} />}
        {!blocks && !isError && <div aria-busy aria-label="Loading blocks" className="h-[900px] animate-pulse rounded bg-nested" />}
        {blocks?.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">There are no blocks here.</p>}
        {blocks && blocks.length > 0 && (
          <div role="table" aria-label="Blocks" aria-busy={isPlaceholderData} className={cn("transition-opacity", isPlaceholderData && "opacity-60")}>
            <div role="row" className={cn(COLUMNS, "border-b py-2.5 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.1em] text-faint")}>
              <span role="columnheader">Height</span>
              <span role="columnheader">Proposer</span>
              <span role="columnheader" className="max-sm:hidden">
                Hash
              </span>
              <span role="columnheader" className="text-right">
                Txs
              </span>
              <span role="columnheader" className="text-right">
                Time
              </span>
            </div>
            {blocks.slice(0, BLOCKS_PER_PAGE).map(block => (
              <BlockRow key={block.height} block={block} now={now} isRecent={isNewestPage} />
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}

function BlockRow({ block: { height, hash, proposer, transactionCount, datetime }, now, isRecent }: { block: ListedBlock; now: number; isRecent: boolean }) {
  return (
    <div role="row" className={cn(COLUMNS, "items-center border-b border-muted py-2.5 font-mono text-xs leading-none")}>
      <span role="cell">
        <Link href={UrlService.block(height)}>{formatNumber(height)}</Link>
      </span>
      <span role="cell" className="min-w-0 font-sans text-[13px]">
        <ValidatorName validator={{ ...proposer, hexAddress: proposer.address }} />
      </span>
      <span role="cell" title={hash} className="text-faint max-sm:hidden">
        {formatHash(hash)}
      </span>
      <span role="cell" className={cn("text-right tabular-nums", transactionCount === 0 && "text-faint")}>
        {formatNumber(transactionCount)}
      </span>
      <span role="cell" className="text-right text-muted-foreground">
        <BlockTime time={new Date(datetime).getTime()} now={now} isRecent={isRecent} />
      </span>
    </div>
  );
}

function BlockTime({ time, now, isRecent }: { time: number; now: number; isRecent: boolean }) {
  const ago = <span title={formatDateTime(time)}>{formatAgo(time, now)}</span>;

  if (isRecent) return ago;

  return (
    <>
      <span className="max-sm:hidden">{formatDateTime(time)}</span>
      <span className="sm:hidden">{ago}</span>
    </>
  );
}
