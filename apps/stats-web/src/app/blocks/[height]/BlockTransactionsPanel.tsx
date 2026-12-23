import { useState } from "react";

import { Link } from "@/components/Link/Link";
import { Panel, PanelTitle } from "@/components/stats/Panel";
import { ShowMoreButton } from "@/components/stats/ShowMoreButton";
import { messageTypeName } from "@/lib/chainActivity/chainActivity";
import { formatCoins } from "@/lib/coins/coins";
import { EMPTY_VALUE, formatHash, formatNumber } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { cn } from "@/lib/utils";
import type { ExplorerBlock } from "@/services/explorer-api/explorer-api.service";

const COLUMNS = "grid grid-cols-[96px_minmax(0,1fr)_60px] gap-x-3 sm:grid-cols-[110px_minmax(0,1fr)_80px_130px_130px] sm:gap-x-5";

/** A block can hold more than a thousand. */
const ROWS_PER_STEP = 50;

export function BlockTransactionsPanel({ transactions }: { transactions: ExplorerBlock["transactions"] }) {
  const [rowCount, setRowCount] = useState(ROWS_PER_STEP);

  return (
    <Panel label="Transactions" className="flex flex-col gap-3 px-5 py-5 sm:px-6">
      <PanelTitle>Transactions</PanelTitle>
      {transactions.length === 0 ? (
        <p className="text-sm text-muted-foreground">This block has no transactions.</p>
      ) : (
        <div role="table" aria-label="Transactions">
          <div role="row" className={cn(COLUMNS, "border-b pb-2.5 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.1em] text-faint")}>
            <span role="columnheader">Hash</span>
            <span role="columnheader">Type</span>
            <span role="columnheader">Result</span>
            <span role="columnheader" className="text-right max-sm:hidden">
              Gas used
            </span>
            <span role="columnheader" className="text-right max-sm:hidden">
              Fee
            </span>
          </div>
          {transactions.slice(0, rowCount).map(({ hash, code, error, messages, gasUsed, fee }) => (
            <div key={hash} role="row" className={cn(COLUMNS, "border-b border-muted py-2.5 font-mono text-xs")}>
              <span role="cell" title={hash}>
                <Link href={UrlService.transaction(hash)}>{formatHash(hash)}</Link>
              </span>
              <span role="cell" className="truncate font-sans text-[13px]" title={messages.map(({ type }) => messageTypeName(type)).join(", ")}>
                {messages.length > 0 ? messageTypeName(messages[0].type) : EMPTY_VALUE}
                {messages.length > 1 && <span className="text-faint"> +{messages.length - 1}</span>}
              </span>
              <span role="cell" title={error ?? undefined} className={code === 0 ? "text-muted-foreground" : "text-akash"}>
                {code === 0 ? "Success" : "Failed"}
              </span>
              <span role="cell" className="text-right tabular-nums text-muted-foreground max-sm:hidden">
                {formatNumber(gasUsed)}
              </span>
              <span role="cell" className="text-right tabular-nums max-sm:hidden">
                {formatCoins(fee) || "None"}
              </span>
            </div>
          ))}
        </div>
      )}
      {transactions.length > rowCount && <ShowMoreButton isLoading={false} onClick={() => setRowCount(rowCount + ROWS_PER_STEP)} />}
    </Panel>
  );
}
