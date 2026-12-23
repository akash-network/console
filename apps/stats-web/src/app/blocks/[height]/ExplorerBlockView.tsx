"use client";
import { BlockFactsPanel } from "./BlockFactsPanel";
import { BlockSignaturesPanel } from "./BlockSignaturesPanel";
import { BlockTransactionsPanel } from "./BlockTransactionsPanel";

import { Link } from "@/components/Link/Link";
import { Eyebrow, LoadError } from "@/components/stats/Panel";
import { formatNumber } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { useBlockStats, useExplorerBlock } from "@/queries";

const STEP_LINK = "rounded-md border bg-nested px-3 py-2 text-xs font-medium leading-none text-muted-foreground hover:text-foreground hover:no-underline";

export function ExplorerBlockView({ height }: { height: number }) {
  const { data: block, isError, refetch } = useExplorerBlock(height);
  const { data: stats } = useBlockStats();
  const hasNext = !!stats && stats.latestHeight > height;

  return (
    <div className="flex flex-col gap-4 pt-7">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-3">
          <Eyebrow>Block</Eyebrow>
          <h1 className="text-2xl font-semibold leading-tight tracking-[-0.025em]">Block {formatNumber(height)}</h1>
        </div>
        <nav aria-label="Nearby blocks" className="flex gap-2">
          {height > 1 && (
            <Link href={UrlService.block(height - 1)} className={STEP_LINK}>
              Previous
            </Link>
          )}
          {hasNext && (
            <Link href={UrlService.block(height + 1)} className={STEP_LINK}>
              Next
            </Link>
          )}
        </nav>
      </header>

      {block === undefined && isError && <LoadError subject="this block" onRetry={() => refetch()} />}
      {block === undefined && !isError && <div aria-busy aria-label="Loading the block" className="h-80 animate-pulse rounded-lg bg-nested" />}
      {block === null && (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {stats && stats.latestHeight < height
            ? `The chain has not reached this block yet. The latest is ${formatNumber(stats.latestHeight)}.`
            : "This block is not indexed."}
        </p>
      )}
      {block && (
        <>
          <BlockFactsPanel block={block} />
          <BlockTransactionsPanel transactions={block.transactions} />
          <BlockSignaturesPanel height={height} />
        </>
      )}
    </div>
  );
}
