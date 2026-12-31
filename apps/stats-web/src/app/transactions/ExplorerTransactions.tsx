"use client";
import { useState } from "react";
import { useSearchParams } from "next/navigation";

import { TransactionFilterBar } from "./TransactionFilterBar";
import { TransactionsHeader } from "./TransactionsHeader";

import { Link } from "@/components/Link/Link";
import { FollowToggle } from "@/components/stats/FollowToggle";
import { PageLink } from "@/components/stats/PageLink";
import { LoadError, Panel } from "@/components/stats/Panel";
import { TransactionResultLabel, TransactionType } from "@/components/transactions/TransactionCells";
import { useNow } from "@/hooks/useNow";
import { formatCoin, formatCoins } from "@/lib/coins/coins";
import { formatAgo, formatDateTime, formatHash, formatNumber } from "@/lib/statsFormat/statsFormat";
import { parseTransactionFilters } from "@/lib/transactionFilters/transactionFilters";
import { UrlService } from "@/lib/urlUtils";
import { cn } from "@/lib/utils";
import { useExplorerTransactions, useTokenUnits } from "@/queries";
import type { ExplorerTransaction } from "@/services/explorer-api/explorer-api.service";

const COLUMNS =
  "grid grid-cols-[96px_minmax(0,1fr)_56px_60px] gap-x-3 md:grid-cols-[104px_minmax(0,1.2fr)_64px_minmax(0,1fr)_minmax(0,0.8fr)_88px_72px] md:gap-x-5";

export function ExplorerTransactions() {
  const now = useNow(1000);
  const [isFollowing, setIsFollowing] = useState(true);
  const filters = parseTransactionFilters(useSearchParams());
  const isNewestPage = filters.before === undefined;
  const { data, isError, isPlaceholderData, refetch } = useExplorerTransactions(filters, { isLive: isNewestPage && isFollowing });
  const olderBefore = !isPlaceholderData && data?.nextCursor;

  return (
    <div className="flex flex-col gap-4 pt-7">
      <TransactionsHeader current="list" />

      <Panel label="Transactions" className="flex flex-col gap-4 px-4 py-5 sm:px-6">
        <TransactionFilterBar filters={filters} />

        <div className="flex flex-wrap items-center justify-between gap-3">
          {isNewestPage ? <FollowToggle subject="transactions" isFollowing={isFollowing} onChange={setIsFollowing} /> : <span />}
          <nav aria-label="Pages of transactions" className="flex gap-2">
            {!isNewestPage && <PageLink href={UrlService.transactions({ ...filters, before: undefined })}>Latest</PageLink>}
            {olderBefore && <PageLink href={UrlService.transactions({ ...filters, before: olderBefore })}>Older</PageLink>}
          </nav>
        </div>

        {!data && isError && <LoadError subject="transactions" onRetry={() => refetch()} />}
        {!data && !isError && <div aria-busy aria-label="Loading transactions" className="h-[900px] animate-pulse rounded bg-nested" />}
        {data?.data.length === 0 && (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {data.nextCursor ? "Nothing matches in this part of the chain. Go to older transactions to look further back." : "No transaction matches."}
          </p>
        )}
        {data && data.data.length > 0 && (
          <div role="table" aria-label="Transactions" aria-busy={isPlaceholderData} className={cn("transition-opacity", isPlaceholderData && "opacity-60")}>
            <div role="row" className={cn(COLUMNS, "border-b pb-2.5 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.1em] text-faint")}>
              <span role="columnheader">Hash</span>
              <span role="columnheader">Type</span>
              <span role="columnheader">Result</span>
              <span role="columnheader" className="text-right max-md:hidden">
                Amount
              </span>
              <span role="columnheader" className="text-right max-md:hidden">
                Fee
              </span>
              <span role="columnheader" className="text-right max-md:hidden">
                Block
              </span>
              <span role="columnheader" className="text-right">
                Time
              </span>
            </div>
            {data.data.map(transaction => (
              <TransactionRow key={transaction.hash} transaction={transaction} now={now} />
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}

function TransactionRow({ transaction: { hash, code, error, messages, fee, height, datetime }, now }: { transaction: ExplorerTransaction; now: number }) {
  const units = useTokenUnits();
  const time = Date.parse(datetime);
  const amount = messages[0]?.amount;

  return (
    <div role="row" className={cn(COLUMNS, "items-center border-b border-muted py-2.5 font-mono text-xs")}>
      <span role="cell" title={hash}>
        <Link href={UrlService.transaction(hash)}>{formatHash(hash)}</Link>
      </span>
      <span role="cell" className="truncate">
        <TransactionType messages={messages} />
      </span>
      <span role="cell">
        <TransactionResultLabel code={code} error={error} />
      </span>
      <span role="cell" className="truncate text-right tabular-nums max-md:hidden">
        {amount && formatCoin(amount, units)}
      </span>
      <span role="cell" className="truncate text-right tabular-nums text-muted-foreground max-md:hidden">
        {formatCoins(fee, units) || "None"}
      </span>
      <span role="cell" className="text-right max-md:hidden">
        <Link href={UrlService.block(height)}>{formatNumber(height)}</Link>
      </span>
      <span role="cell" title={formatDateTime(time)} className="text-right text-faint">
        {formatAgo(time, now)}
      </span>
    </div>
  );
}
