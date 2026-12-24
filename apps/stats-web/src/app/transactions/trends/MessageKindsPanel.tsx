import { useState } from "react";

import { Link } from "@/components/Link/Link";
import { LoadError, MeterBar, Panel, PanelTitle } from "@/components/stats/Panel";
import { ShowMoreButton } from "@/components/stats/ShowMoreButton";
import { toMessageKinds } from "@/lib/messageTypes/messageTypes";
import { formatNumber, formatShare } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { cn } from "@/lib/utils";
import { useMessageTypes } from "@/queries";

const ROWS_PER_STEP = 12;
const COLUMNS = "grid grid-cols-[minmax(0,1fr)_96px_64px] gap-x-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_110px_80px] sm:gap-x-5";

export function MessageKindsPanel({ days }: { days: number }) {
  const [rowCount, setRowCount] = useState(ROWS_PER_STEP);
  const { data, isError, isPlaceholderData, refetch } = useMessageTypes(days);
  const kinds = data && toMessageKinds(data).filter(({ transactionCount }) => transactionCount > 0);

  return (
    <Panel label="Most used types" className="flex flex-col gap-3 px-5 py-5 sm:px-6">
      <PanelTitle>Most used types</PanelTitle>
      <p className="text-xs text-muted-foreground">Over the period picked above. A transaction with several types of message counts for each of them.</p>

      {!kinds && isError && <LoadError subject="the types" onRetry={() => refetch()} />}
      {!kinds && !isError && <div aria-busy aria-label="Loading the types" className="h-80 animate-pulse rounded bg-nested" />}
      {kinds?.length === 0 && <p className="text-sm text-muted-foreground">There were no transactions in this period.</p>}
      {kinds && kinds.length > 0 && (
        <div role="table" aria-label="Most used types" aria-busy={isPlaceholderData} className={cn(isPlaceholderData && "opacity-60")}>
          <div role="row" className={cn(COLUMNS, "border-b pb-2.5 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.1em] text-faint")}>
            <span role="columnheader">Type</span>
            <span role="columnheader" className="text-right sm:col-span-2">
              Transactions
            </span>
            <span role="columnheader" className="text-right">
              Failed
            </span>
          </div>
          {kinds.slice(0, rowCount).map(({ name, label, transactionCount, failedCount }) => (
            <div key={name} role="row" className={cn(COLUMNS, "items-center border-b border-muted py-2.5 font-mono text-xs tabular-nums")}>
              <span role="cell" className="truncate font-sans text-[13px]">
                <Link href={UrlService.transactions({ type: name })}>{label}</Link>
              </span>
              <MeterBar percent={(transactionCount / kinds[0].transactionCount) * 100} className="max-sm:hidden" />
              <span role="cell" className="text-right">
                {formatNumber(transactionCount)}
              </span>
              <span role="cell" className="text-right text-muted-foreground">
                {formatShare(failedCount / transactionCount)}
              </span>
            </div>
          ))}
        </div>
      )}
      {kinds && kinds.length > rowCount && <ShowMoreButton subject="types" onClick={() => setRowCount(rowCount + ROWS_PER_STEP)} />}
    </Panel>
  );
}
