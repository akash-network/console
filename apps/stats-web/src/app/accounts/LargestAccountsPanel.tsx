"use client";
import { AccountLink } from "@/components/AccountLink";
import { LoadError, Panel, PanelTitle } from "@/components/stats/Panel";
import { ShowMoreButton } from "@/components/stats/ShowMoreButton";
import { EMPTY_VALUE, formatAddress, formatAkt, formatNumber, formatShare } from "@/lib/statsFormat/statsFormat";
import { cn } from "@/lib/utils";
import { useAccounts, useAddressName } from "@/queries";
import type { RankedAccount } from "@/services/explorer-api/explorer-api.service";

const COLUMNS = "grid grid-cols-[32px_minmax(0,1fr)_92px] gap-x-3 lg:grid-cols-[44px_minmax(0,1fr)_110px_110px_110px_120px_72px] lg:gap-x-5";

export function LargestAccountsPanel() {
  const { data, isError, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } = useAccounts();
  const accounts = data?.pages.flatMap(page => page.accounts);

  return (
    <Panel label="Largest holders" className="flex flex-col gap-3 px-5 py-5 sm:px-6">
      <PanelTitle>Largest holders</PanelTitle>

      {!accounts && isError && <LoadError subject="the largest holders" onRetry={() => refetch()} />}
      {!accounts && !isError && <div aria-busy aria-label="Loading the largest holders" className="h-96 animate-pulse rounded bg-nested" />}

      {accounts && (
        <div role="table" aria-label="Largest holders">
          <div role="row" className={cn(COLUMNS, "border-b pb-2.5 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.1em] text-faint")}>
            <span role="columnheader">#</span>
            <span role="columnheader">Account</span>
            {["Available", "Staked", "Unbonding"].map(title => (
              <span key={title} role="columnheader" className="text-right max-lg:hidden">
                {title}
              </span>
            ))}
            <span role="columnheader" className="text-right">
              Total
            </span>
            <span role="columnheader" className="text-right max-lg:hidden">
              Share
            </span>
          </div>
          {accounts.map(account => (
            <AccountRow key={account.rank} account={account} />
          ))}
        </div>
      )}

      {hasNextPage && <ShowMoreButton subject="holders" isLoading={isFetchingNextPage} onClick={() => fetchNextPage()} />}
    </Panel>
  );
}

function AccountRow({ account: { rank, address, available, delegated, unbonding, total, share } }: { account: RankedAccount }) {
  const isNamed = !!useAddressName(address);

  return (
    <div role="row" className={cn(COLUMNS, "items-center border-b border-muted py-2.5 font-mono text-xs tabular-nums")}>
      <span role="cell" className="text-faint">
        {formatNumber(rank)}
      </span>
      <span role="cell" className="min-w-0 truncate">
        <AccountLink address={address} />
        {isNamed && <span className="ml-2 text-[11px] text-faint max-sm:hidden">{formatAddress(address)}</span>}
      </span>
      {[available, delegated, unbonding].map((amount, index) => (
        <span key={index} role="cell" className="text-right text-muted-foreground max-lg:hidden">
          {amount === "0" ? EMPTY_VALUE : formatAkt(amount)}
        </span>
      ))}
      <span role="cell" className="text-right">
        {formatAkt(total)}
        <span className="block text-[11px] text-faint lg:hidden">{share === null ? EMPTY_VALUE : formatShare(share)}</span>
      </span>
      <span role="cell" className="text-right text-muted-foreground max-lg:hidden">
        {share === null ? EMPTY_VALUE : formatShare(share)}
      </span>
    </div>
  );
}
