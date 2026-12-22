"use client";
import { useState } from "react";

import { Link } from "@/components/Link/Link";
import { LoadError, Panel, PanelTitle } from "@/components/stats/Panel";
import { ShowMoreButton } from "@/components/stats/ShowMoreButton";
import { SegmentedTabs } from "@/components/stats/Toggles";
import { signedStakeChange, stakeChangeLabel } from "@/lib/stakeFlows/stakeFlows";
import { formatAddress, formatAgo, formatAktChange, formatDateTime, formatHash } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { cn } from "@/lib/utils";
import { useValidatorStakeChanges } from "@/queries";
import type { StakeChange, StakeChangeFilter } from "@/services/explorer-api/explorer-api.service";

const COLUMNS = "grid grid-cols-[minmax(0,1fr)_112px] gap-x-3 gap-y-1 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_120px_72px_96px] md:gap-x-5";
const FILTERS: Array<{ value: StakeChangeFilter | "all"; label: string }> = [
  { value: "all", label: "All" },
  { value: "delegate", label: "Delegated" },
  { value: "undelegate", label: "Undelegated" },
  { value: "redelegate", label: "Redelegated" }
];

export function ValidatorStakeChangesPanel({ operatorAddress }: { operatorAddress: string }) {
  const [filter, setFilter] = useState<StakeChangeFilter | "all">("all");
  const { data, isError, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } = useValidatorStakeChanges(
    operatorAddress,
    filter === "all" ? undefined : filter
  );
  const changes = data?.pages.flatMap(page => page.changes);

  return (
    <Panel label="Stake changes" className="flex flex-col gap-4 px-5 py-5 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PanelTitle>Stake changes</PanelTitle>
        <SegmentedTabs<StakeChangeFilter | "all"> label="Kind of change" options={FILTERS} value={filter} onChange={setFilter} />
      </div>

      {!changes && isError && <LoadError subject="stake changes" onRetry={() => refetch()} />}
      {!changes && !isError && <div aria-busy aria-label="Loading stake changes" className="h-60 animate-pulse rounded bg-nested" />}
      {changes?.length === 0 && <p className="text-sm text-muted-foreground">No such change has been recorded.</p>}

      {changes && changes.length > 0 && (
        <div role="table" aria-label="Stake changes">
          <div role="row" className={cn(COLUMNS, "border-b pb-2.5 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.1em] text-faint")}>
            <span role="columnheader">Change</span>
            <span role="columnheader" className="max-md:hidden">
              Account
            </span>
            <span role="columnheader" className="text-right">
              Amount
            </span>
            <span role="columnheader" className="max-md:hidden">
              Time
            </span>
            <span role="columnheader" className="text-right max-md:hidden">
              Transaction
            </span>
          </div>
          {changes.map((change, index) => (
            <StakeChangeRow key={`${change.txHash}-${index}`} change={change} />
          ))}
        </div>
      )}

      {hasNextPage && <ShowMoreButton subject="stake changes" isLoading={isFetchingNextPage} onClick={() => fetchNextPage()} />}
    </Panel>
  );
}

function StakeChangeRow({ change }: { change: StakeChange }) {
  const { type, otherValidator, delegator, datetime, txHash } = change;
  const time = new Date(datetime).getTime();

  return (
    <div role="row" className={cn(COLUMNS, "items-center border-b border-muted py-2.5 text-xs")}>
      <span role="cell" className="truncate">
        {stakeChangeLabel(type)}{" "}
        {otherValidator && (
          <Link href={UrlService.validator(otherValidator.operatorAddress)} className="font-medium text-foreground hover:text-akash hover:no-underline">
            {otherValidator.moniker?.trim() || formatAddress(otherValidator.operatorAddress)}
          </Link>
        )}
      </span>
      <span role="cell" className="truncate font-mono max-md:order-3">
        <Link href={UrlService.address(delegator)} title={delegator}>
          {formatAddress(delegator)}
        </Link>
      </span>
      <span role="cell" className="text-right font-mono tabular-nums">
        {formatAktChange(signedStakeChange(change))}
      </span>
      <span role="cell" title={formatDateTime(time)} className="font-mono text-faint max-md:order-4 max-md:text-right">
        {formatAgo(time)}
      </span>
      <span role="cell" className="text-right font-mono max-md:hidden">
        <Link href={UrlService.transaction(txHash)} title={txHash}>
          {formatHash(txHash)}
        </Link>
      </span>
    </div>
  );
}
