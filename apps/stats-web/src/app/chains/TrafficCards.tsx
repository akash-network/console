import { StatCard } from "@/components/stats/Panel";
import type { TrafficPeriod } from "@/lib/chainRoutes/chainRoutes";
import { sumTraffic } from "@/lib/chainRoutes/chainRoutes";
import { formatNumber, formatUsdValue } from "@/lib/statsFormat/statsFormat";
import type { ChainRoute } from "@/services/explorer-api/explorer-api.service";

export function TrafficCards({ routes, period }: { routes: ChainRoute[]; period: TrafficPeriod }) {
  const arrivals = sumTraffic(routes.map(route => route.arrivals[period]));
  const departures = sumTraffic(routes.map(route => route.departures[period]));
  const withoutPrice = arrivals.withoutPrice + departures.withoutPrice;

  return (
    <>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Transfers to Akash" value={formatNumber(arrivals.transfers)} />
        <StatCard label="Transfers from Akash" value={formatNumber(departures.transfers)} />
        <StatCard label="Value to Akash" value={formatUsdValue(arrivals.valueUsd)} />
        <StatCard label="Value from Akash" value={formatUsdValue(departures.valueUsd)} />
      </div>
      {withoutPrice > 0 && (
        <p className="-mt-1 text-xs text-muted-foreground">
          The value leaves out {formatNumber(withoutPrice)} {withoutPrice === 1 ? "transfer" : "transfers"} of tokens without a known price.
        </p>
      )}
    </>
  );
}
