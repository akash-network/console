"use client";
import { useState } from "react";

import { AccountLink } from "@/components/AccountLink";
import { LoadError, Panel, PanelTitle } from "@/components/stats/Panel";
import { ShowMoreButton } from "@/components/stats/ShowMoreButton";
import type { TokenUnits } from "@/lib/coins/coins";
import { formatWholeAmount } from "@/lib/coins/coins";
import { formatNumber, formatShare } from "@/lib/statsFormat/statsFormat";
import { cn } from "@/lib/utils";
import { useTokenHolders } from "@/queries";
import type { Token } from "@/services/explorer-api/explorer-api.service";

const ROWS_PER_STEP = 25;
const COLUMNS = "grid grid-cols-[32px_minmax(0,1fr)_auto_64px] gap-x-3 sm:grid-cols-[44px_minmax(0,1fr)_200px_90px] sm:gap-x-5";

export function TokenHoldersPanel({ token: { denom, supply, holders: holderCount }, units }: { token: Token; units: TokenUnits }) {
  const { data: holders, isError, refetch } = useTokenHolders(denom);
  const [rowCount, setRowCount] = useState(ROWS_PER_STEP);
  const isCut = !!holders && holderCount !== null && holderCount > holders.length && rowCount >= holders.length;

  return (
    <Panel label="Largest holders" className="flex flex-col gap-3 px-5 py-5 sm:px-6">
      <PanelTitle>Largest holders</PanelTitle>

      {!holders && isError && <LoadError subject="the largest holders" onRetry={() => refetch()} />}
      {!holders && !isError && <div aria-busy aria-label="Loading the largest holders" className="h-60 animate-pulse rounded bg-nested" />}
      {holders?.length === 0 && <p className="text-sm text-muted-foreground">No account holds this token.</p>}

      {holders && holders.length > 0 && (
        <div role="table" aria-label="Largest holders">
          <div role="row" className={cn(COLUMNS, "border-b pb-2.5 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.1em] text-faint")}>
            <span role="columnheader">#</span>
            <span role="columnheader">Account</span>
            <span role="columnheader" className="text-right">
              Amount
            </span>
            <span role="columnheader" className="text-right">
              Share
            </span>
          </div>
          {holders.slice(0, rowCount).map(({ address, amount }, index) => (
            <div key={address} role="row" className={cn(COLUMNS, "border-b border-muted py-2.5 font-mono text-xs tabular-nums")}>
              <span role="cell" className="text-faint">
                {index + 1}
              </span>
              <span role="cell" className="truncate">
                <AccountLink address={address} />
              </span>
              <span role="cell" className="text-right">
                {formatWholeAmount({ denom, amount }, units)}
              </span>
              <span role="cell" className="text-right text-muted-foreground">
                {formatShare(Number(supply) > 0 ? Number(amount) / Number(supply) : undefined)}
              </span>
            </div>
          ))}
        </div>
      )}

      {holders && holders.length > rowCount && <ShowMoreButton subject="holders" onClick={() => setRowCount(count => count + ROWS_PER_STEP)} />}
      {isCut && (
        <p className="text-xs text-muted-foreground">
          The largest {formatNumber(holders.length)} of {formatNumber(holderCount)} holders.
        </p>
      )}
    </Panel>
  );
}
