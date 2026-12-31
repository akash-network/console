import { useState } from "react";

import { AccountLink } from "@/components/AccountLink";
import { Link } from "@/components/Link/Link";
import { FilterSelect } from "@/components/stats/FilterSelect";
import { LoadError, Panel, PanelTitle } from "@/components/stats/Panel";
import { ShowMoreButton } from "@/components/stats/ShowMoreButton";
import { SegmentedTabs } from "@/components/stats/Toggles";
import { useNow } from "@/hooks/useNow";
import type { TransferDirection, TransferFilters, TransferOutcome } from "@/lib/chainRoutes/chainRoutes";
import { chainLabel, channelName, isAkashSide, transferOutcomeLabel } from "@/lib/chainRoutes/chainRoutes";
import { formatCoin } from "@/lib/coins/coins";
import { formatAddress, formatAgo, formatDateTime, formatHash } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { cn } from "@/lib/utils";
import { useChainTransfers, useTokenUnits } from "@/queries";
import type { ChainRoute, ChainTransfer } from "@/services/explorer-api/explorer-api.service";

const COLUMNS =
  "grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1fr)_84px_64px_104px] md:gap-x-5";

const OUTCOME_OPTIONS: Array<{ value: TransferOutcome | ""; label: string }> = [
  { value: "", label: "All outcomes" },
  { value: "received", label: "Arrived" },
  { value: "refused", label: "Refused" },
  { value: "timed_out", label: "Timed out" },
  { value: "waiting", label: "On their way" }
];

export function TransfersPanel({ routes, channel }: { routes: ChainRoute[]; channel?: number }) {
  const [filters, setFilters] = useState<TransferFilters>({});
  const { data, isError, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } = useChainTransfers({ ...filters, channel });
  const transfers = data?.pages.flatMap(page => page.data);
  const applyFilter = (change: TransferFilters) => setFilters(current => ({ ...current, ...change }));

  return (
    <Panel label="Transfers" className="flex flex-col gap-4 px-5 py-5 sm:px-6">
      <PanelTitle>Transfers</PanelTitle>

      <div role="search" aria-label="Filter transfers" className="flex flex-wrap items-center gap-2.5">
        <SegmentedTabs<TransferDirection | "all">
          label="Direction"
          options={[
            { value: "all", label: "All" },
            { value: "in", label: "To Akash" },
            { value: "out", label: "From Akash" }
          ]}
          value={filters.direction ?? "all"}
          onChange={direction => applyFilter({ direction: direction === "all" ? undefined : direction })}
        />
        <FilterSelect
          label="Outcome"
          options={OUTCOME_OPTIONS}
          value={filters.outcome ?? ""}
          onChange={outcome => applyFilter({ outcome: outcome || undefined })}
        />
      </div>

      {!transfers && isError && <LoadError subject="the transfers" onRetry={() => refetch()} />}
      {!transfers && !isError && <div aria-busy aria-label="Loading the transfers" className="h-60 animate-pulse rounded bg-nested" />}
      {transfers?.length === 0 && <p className="text-sm text-muted-foreground">No transfer matches.</p>}

      {transfers && transfers.length > 0 && (
        <div role="table" aria-label="Transfers">
          <div
            role="row"
            className={cn(COLUMNS, "border-b pb-2.5 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.1em] text-faint max-md:hidden")}
          >
            <span role="columnheader">Route</span>
            <span role="columnheader" className="text-right">
              Amount
            </span>
            <span role="columnheader">From</span>
            <span role="columnheader">To</span>
            <span role="columnheader">Outcome</span>
            <span role="columnheader">Time</span>
            <span role="columnheader" className="text-right">
              Transaction
            </span>
          </div>
          {transfers.map(transfer => (
            <TransferRow
              key={`${transfer.direction}-${transfer.channel}-${transfer.sequence}`}
              transfer={transfer}
              route={routes.find(route => route.channel === transfer.channel)}
            />
          ))}
        </div>
      )}

      {hasNextPage && <ShowMoreButton subject="transfers" isLoading={isFetchingNextPage} onClick={() => fetchNextPage()} />}
    </Panel>
  );
}

function TransferRow({ transfer, route }: { transfer: ChainTransfer; route: ChainRoute | undefined }) {
  const now = useNow(60_000);
  const units = useTokenUnits();
  const { direction, channel, denom, amount, sender, receiver, outcome, datetime, txHash } = transfer;
  const chain = route ? chainLabel(route) : channelName(channel);
  const time = Date.parse(datetime);
  const outcomeLabel = transferOutcomeLabel(transfer, now);
  const hasTrouble = outcome === "refused" || outcome === "timed_out" || outcomeLabel === "Late";

  return (
    <div role="row" className={cn(COLUMNS, "items-center border-b border-muted py-2.5 text-xs")}>
      <span role="cell" className="truncate" title={channelName(channel)}>
        {direction === "in" ? `${chain} → Akash` : `Akash → ${chain}`}
      </span>
      <span role="cell" className="truncate text-right font-mono tabular-nums">
        {formatCoin({ denom, amount }, units)}
      </span>
      <TransferAddress side="sender" direction={direction} address={sender} />
      <TransferAddress side="receiver" direction={direction} address={receiver} />
      <span role="cell" className={cn("truncate", hasTrouble ? "text-akash" : "text-muted-foreground")}>
        {outcomeLabel}
      </span>
      <span role="cell" title={formatDateTime(time)} className="font-mono text-faint max-md:text-right">
        {formatAgo(time, now)}
      </span>
      <span role="cell" className="truncate text-right font-mono max-md:col-span-2 max-md:text-left">
        <Link href={UrlService.transaction(txHash)} title={txHash}>
          {formatHash(txHash)}
        </Link>
      </span>
    </div>
  );
}

function TransferAddress({ side, direction, address }: { side: "sender" | "receiver"; direction: TransferDirection; address: string }) {
  return (
    <span role="cell" className="truncate font-mono max-md:hidden" title={address}>
      {isAkashSide(direction, side, address) ? <AccountLink address={address} /> : <span className="text-muted-foreground">{formatAddress(address)}</span>}
    </span>
  );
}
