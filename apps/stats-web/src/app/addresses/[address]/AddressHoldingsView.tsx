"use client";
import { AddressMarketplacePanels } from "./AddressMarketplacePanels";
import { AddressStakePanel } from "./AddressStakePanel";
import { AddressTokensPanel } from "./AddressTokensPanel";
import { AddressTotalPanel } from "./AddressTotalPanel";
import { AddressUnbondingPanel } from "./AddressUnbondingPanel";
import { AddressVestingPanel } from "./AddressVestingPanel";
import { AddressVotesPanel } from "./AddressVotesPanel";
import { LatestTransactions } from "./LatestTransactions";

import { LoadError, Panel, PanelTitle } from "@/components/stats/Panel";
import { usePricing } from "@/context/PricingProvider";
import { toTokenRows } from "@/lib/addressHoldings/addressHoldings";
import { useAddressHoldings, useTokenUnits } from "@/queries";
import type { TransactionDetail } from "@/types";

export function AddressHoldingsView({ address, latestTransactions }: { address: string; latestTransactions: TransactionDetail[] }) {
  const { data: holdings, isError, refetch } = useAddressHoldings(address);
  const { isLoaded: isPriceLoaded, price } = usePricing();
  const units = useTokenUnits();

  if (!holdings) {
    return isError ? <LoadError subject="what this address holds" onRetry={() => refetch()} /> : <LoadingHoldings />;
  }

  const tokens = toTokenRows(holdings.tokens, isPriceLoaded ? price : undefined, units);
  const vesting = holdings.account?.vesting;
  const stakes = holdings.delegations.filter(({ amount }) => amount !== "0");

  return (
    <div className="flex flex-col gap-4">
      {tokens.length === 0 && (
        <Panel label="Holdings" className="px-5 py-14 text-center text-sm text-muted-foreground">
          {holdings.account ? "This address holds nothing right now." : "Nobody has used this address yet, so it holds nothing."}
        </Panel>
      )}
      {tokens.length > 0 && <AddressTotalPanel holdings={holdings} tokens={tokens} />}

      {tokens.length > 0 && (
        <div className="grid items-start gap-4 lg:grid-cols-[340px_minmax(0,1fr)]">
          <AddressTokensPanel tokens={tokens} />
          <div className="flex min-w-0 flex-col gap-4">
            <AddressStakePanel stakes={stakes} />
            {holdings.unbondings.length > 0 && <AddressUnbondingPanel unbondings={holdings.unbondings} />}
          </div>
        </div>
      )}
      {vesting && <AddressVestingPanel vesting={vesting} />}
      <AddressMarketplacePanels address={address} />
      <AddressVotesPanel address={address} />

      <Panel label="Latest transactions" className="flex flex-col gap-3 px-5 py-5 sm:px-6">
        <PanelTitle>Latest transactions</PanelTitle>
        <LatestTransactions transactions={latestTransactions} />
      </Panel>
    </div>
  );
}

function LoadingHoldings() {
  return (
    <div aria-label="Loading what this address holds" aria-busy className="flex flex-col gap-4">
      <div className="h-64 animate-pulse rounded-lg bg-nested" />
      <div className="h-48 animate-pulse rounded-lg bg-nested" />
    </div>
  );
}
