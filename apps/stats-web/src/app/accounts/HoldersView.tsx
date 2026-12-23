"use client";
import { AccountGroupsPanel } from "./AccountGroupsPanel";
import { AccountsHeader } from "./AccountsHeader";
import { LargestAccountsPanel } from "./LargestAccountsPanel";

import { LoadError, Panel, StatCard } from "@/components/stats/Panel";
import { EMPTY_VALUE, formatDateTime, formatNumber, formatShare } from "@/lib/statsFormat/statsFormat";
import { useAccountDistribution } from "@/queries";

export function HoldersView() {
  const { data: distribution, isError, refetch } = useAccountDistribution();

  return (
    <div className="flex flex-col gap-4 pt-7">
      <AccountsHeader current="holders" />

      {distribution === undefined && isError && (
        <Panel>
          <LoadError subject="the accounts" onRetry={() => refetch()} />
        </Panel>
      )}
      {distribution === undefined && !isError && <div aria-busy aria-label="Loading the accounts" className="h-96 animate-pulse rounded-lg bg-nested" />}
      {distribution === null && (
        <Panel className="px-6 py-10 text-center text-sm text-muted-foreground">The accounts have not been ranked yet. Come back in a few minutes.</Panel>
      )}

      {distribution && (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatCard label="Accounts with AKT" value={formatNumber(distribution.accounts)} />
            {distribution.largest.map(({ accounts, share }) => (
              <StatCard key={accounts} label={`Held by the largest ${formatNumber(accounts)}`} value={share === null ? EMPTY_VALUE : formatShare(share)} />
            ))}
          </div>
          <AccountGroupsPanel groups={distribution.groups} />
          <LargestAccountsPanel />
          <p className="max-w-3xl text-xs leading-relaxed text-muted-foreground">
            Staked and unbonding AKT counts for the account it belongs to, so the chain&apos;s two staking pools are left out. Rewards that nobody has claimed
            yet are not counted. Shares are of the total supply. As of block {formatNumber(distribution.height)},{" "}
            {formatDateTime(Date.parse(distribution.time))}.
          </p>
        </>
      )}
    </div>
  );
}
