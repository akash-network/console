"use client";
import { useState } from "react";

import type { TokenOption } from "./AddressActivityView";
import { ExportButton } from "./ExportButton";

import { Link } from "@/components/Link/Link";
import { FilterSelect } from "@/components/stats/FilterSelect";
import { LoadError, Panel, PanelTitle } from "@/components/stats/Panel";
import { ShowMoreButton } from "@/components/stats/ShowMoreButton";
import { SegmentedTabs } from "@/components/stats/Toggles";
import type { ActivityFilters } from "@/lib/addressActivity/addressActivity";
import { REASON_LABELS } from "@/lib/addressActivity/addressActivity";
import { formatCoin, formatCoinChange } from "@/lib/coins/coins";
import { formatAddress, formatAgo, formatDateTime, formatHash, formatNumber } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { cn } from "@/lib/utils";
import { useAddressActivity } from "@/queries";
import type { BalanceChange, BalanceChangeDirection, BalanceChangeReason } from "@/services/explorer-api/explorer-api.service";

const COLUMNS =
  "grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_72px_104px] md:gap-x-5";
const DATE_INPUT = "h-8 rounded-md border bg-card px-2.5 text-xs outline-none focus:border-akash focus:ring-[3px] focus:ring-akash/20 dark:[color-scheme:dark]";

export function ActivityPanel({ address, tokens }: { address: string; tokens: TokenOption[] }) {
  const [filters, setFilters] = useState<ActivityFilters>({});
  const { data, isError, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } = useAddressActivity(address, filters);
  const changes = data?.pages.flatMap(page => page.changes);
  const applyFilter = (change: ActivityFilters) => setFilters(current => ({ ...current, ...change }));

  return (
    <Panel label="Activity" className="flex flex-col gap-4 px-5 py-5 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PanelTitle>Activity</PanelTitle>
        <ExportButton key={JSON.stringify(filters)} address={address} filters={filters} />
      </div>

      <div role="search" aria-label="Filter activity" className="flex flex-wrap items-center gap-2.5">
        <SegmentedTabs<BalanceChangeDirection | "all">
          label="Direction"
          options={[
            { value: "all", label: "All" },
            { value: "in", label: "In" },
            { value: "out", label: "Out" }
          ]}
          value={filters.direction ?? "all"}
          onChange={direction => applyFilter({ direction: direction === "all" ? undefined : direction })}
        />
        <FilterSelect<BalanceChangeReason | "">
          label="Type of activity"
          options={[{ value: "", label: "All types" }, ...toReasonOptions()]}
          value={filters.reason ?? ""}
          onChange={reason => applyFilter({ reason: reason || undefined })}
        />
        <FilterSelect
          label="Token"
          options={[{ value: "", label: "All tokens" }, ...tokens.map(({ denom, label }) => ({ value: denom, label }))]}
          value={filters.denom ?? ""}
          onChange={denom => applyFilter({ denom: denom || undefined })}
        />
        <span className="flex items-center gap-2 text-xs text-muted-foreground">
          <input
            type="date"
            aria-label="From day"
            max={filters.lastDay}
            value={filters.firstDay ?? ""}
            onChange={event => applyFilter({ firstDay: event.target.value || undefined })}
            className={DATE_INPUT}
          />
          to
          <input
            type="date"
            aria-label="To day"
            min={filters.firstDay}
            value={filters.lastDay ?? ""}
            onChange={event => applyFilter({ lastDay: event.target.value || undefined })}
            className={DATE_INPUT}
          />
        </span>
      </div>

      {!changes && isError && <LoadError subject="the activity" onRetry={() => refetch()} />}
      {!changes && !isError && <div aria-busy aria-label="Loading the activity" className="h-60 animate-pulse rounded bg-nested" />}
      {changes?.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {hasNextPage ? "Nothing matches in the latest activity. Show more to look further back." : "No activity matches."}
        </p>
      )}

      {changes && changes.length > 0 && (
        <div role="table" aria-label="Activity">
          <div
            role="row"
            className={cn(COLUMNS, "border-b pb-2.5 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.1em] text-faint max-md:hidden")}
          >
            <span role="columnheader">Type</span>
            <span role="columnheader">Other account</span>
            <span role="columnheader" className="text-right">
              Amount
            </span>
            <span role="columnheader" className="text-right">
              Balance after
            </span>
            <span role="columnheader">Time</span>
            <span role="columnheader" className="text-right">
              Transaction
            </span>
          </div>
          {changes.map((change, index) => (
            <ActivityRow key={`${change.height}-${index}`} change={change} />
          ))}
        </div>
      )}

      {hasNextPage && <ShowMoreButton subject="activity" isLoading={isFetchingNextPage} onClick={() => fetchNextPage()} />}
    </Panel>
  );
}

function ActivityRow({ change: { reason, counterparty, amount, denom, balanceAfter, datetime, height, txHash } }: { change: BalanceChange }) {
  const time = datetime && Date.parse(datetime);

  return (
    <div role="row" className={cn(COLUMNS, "items-center border-b border-muted py-2.5 text-xs")}>
      <span role="cell" className="truncate">
        {REASON_LABELS[reason]}
      </span>
      <span role="cell" className="truncate font-mono max-md:order-3">
        {counterparty && (
          <Link href={UrlService.address(counterparty)} title={counterparty}>
            {formatAddress(counterparty)}
          </Link>
        )}
      </span>
      <span role="cell" className={cn("truncate text-right font-mono tabular-nums", !amount.startsWith("-") && "text-emerald-600 dark:text-emerald-400")}>
        {formatCoinChange({ denom, amount })}
      </span>
      <span role="cell" className="truncate text-right font-mono tabular-nums text-muted-foreground max-md:hidden">
        {formatCoin({ denom, amount: balanceAfter })}
      </span>
      <span role="cell" title={time ? formatDateTime(time) : undefined} className="font-mono text-faint max-md:order-4 max-md:text-right">
        {time ? formatAgo(time) : "Genesis"}
      </span>
      <span role="cell" className="truncate text-right font-mono max-md:order-5 max-md:col-span-2 max-md:text-left">
        {txHash && (
          <Link href={UrlService.transaction(txHash)} title={txHash}>
            {formatHash(txHash)}
          </Link>
        )}
        {!txHash && time && (
          <Link href={UrlService.block(height)} title="Made by the block itself, not by a transaction">
            {formatNumber(height)}
          </Link>
        )}
      </span>
    </div>
  );
}

function toReasonOptions() {
  return (Object.keys(REASON_LABELS) as BalanceChangeReason[]).map(reason => ({ value: reason, label: REASON_LABELS[reason] }));
}
