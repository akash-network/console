"use client";
import { LeaseTotalsTable } from "./LeaseTotalsTable";

import { Link } from "@/components/Link/Link";
import { LoadError, Panel, PanelTitle } from "@/components/stats/Panel";
import { formatNumber } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { useAddressMarketplaceTotals } from "@/queries";

/** Shows nothing for the many addresses that neither deploy nor provide. */
export function AddressMarketplacePanels({ address }: { address: string }) {
  const { data, isError, refetch } = useAddressMarketplaceTotals(address);

  if (!data) {
    return isError ? (
      <Panel label="Deployments" className="px-5">
        <LoadError subject="what this address does on Akash" onRetry={() => refetch()} />
      </Panel>
    ) : null;
  }

  const { deployments, spending, provider } = data;

  return (
    <>
      {deployments.total > 0 && (
        <Panel label="Deployments" className="flex flex-col gap-4 px-5 py-5 sm:px-6">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <PanelTitle>Deployments</PanelTitle>
            <span className="text-xs text-muted-foreground">
              {formatNumber(deployments.total)} so far, {formatNumber(deployments.active)} open.{" "}
              <Link href={UrlService.addressDeployments(address)}>See them all</Link>
            </span>
          </div>
          {spending.length > 0 ? (
            <LeaseTotalsTable label="Spending" amountLabel="Spent" totals={spending} />
          ) : (
            <p className="text-sm text-muted-foreground">None of them got a lease, so they cost nothing.</p>
          )}
        </Panel>
      )}
      {provider && (
        <Panel label="Provider" className="flex flex-col gap-4 px-5 py-5 sm:px-6">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <PanelTitle>Provider</PanelTitle>
            <span className="break-all font-mono text-xs text-muted-foreground">
              {provider.hostUri}
              {!provider.isRegistered && <span className="font-sans"> · no longer registered</span>}
            </span>
          </div>
          {provider.earnings.length > 0 ? (
            <LeaseTotalsTable label="Earnings" amountLabel="Earned" totals={provider.earnings} />
          ) : (
            <p className="text-sm text-muted-foreground">This provider has not won a lease yet.</p>
          )}
        </Panel>
      )}
    </>
  );
}
