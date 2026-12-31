import { useState } from "react";

import { AccountLink } from "@/components/AccountLink";
import { LoadError, Panel, PanelTitle } from "@/components/stats/Panel";
import { ShowMoreButton } from "@/components/stats/ShowMoreButton";
import { useNow } from "@/hooks/useNow";
import type { TrafficPeriod } from "@/lib/chainRoutes/chainRoutes";
import { chainLabel, channelName, TRAFFIC_PERIODS } from "@/lib/chainRoutes/chainRoutes";
import { formatAgo, formatDateTime, formatNumber } from "@/lib/statsFormat/statsFormat";
import { cn } from "@/lib/utils";
import { useRelayers } from "@/queries";
import type { ChainRoute, Relayer } from "@/services/explorer-api/explorer-api.service";

const ROWS_PER_STEP = 10;
const COLUMNS = "grid grid-cols-[minmax(0,1fr)_64px_72px] gap-x-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_90px_100px_90px] md:gap-x-5";

interface RelayersPanelProps {
  routes: ChainRoute[];
  period: TrafficPeriod;
  channel?: number;
}

export function RelayersPanel({ routes, period, channel }: RelayersPanelProps) {
  const [rowCount, setRowCount] = useState(ROWS_PER_STEP);
  const { days, label } = TRAFFIC_PERIODS.find(({ value }) => value === period)!;
  const { data, isError, isPlaceholderData, refetch } = useRelayers({ channel, days });
  const isEmptyFromAnotherPeriod = isPlaceholderData && data?.length === 0;
  const relayers = isEmptyFromAnotherPeriod ? undefined : data;

  return (
    <Panel label="Relayers" className="flex flex-col gap-3 px-5 py-5 sm:px-6">
      <PanelTitle>Relayers</PanelTitle>
      <p className="text-xs text-muted-foreground">
        Relayers carry transfers between the chains and pay the fees for it. These did so in the last {label}, by the account they use on Akash.
      </p>

      {!relayers && isError && <LoadError subject="the relayers" onRetry={() => refetch()} />}
      {!relayers && !isError && <div aria-busy aria-label="Loading the relayers" className="h-40 animate-pulse rounded bg-nested" />}
      {relayers?.length === 0 && <p className="text-sm text-muted-foreground">Nobody carried a transfer in this period.</p>}
      {relayers && relayers.length > 0 && (
        <div role="table" aria-label="Relayers" aria-busy={isPlaceholderData} className={cn(isPlaceholderData && "opacity-60")}>
          <div role="row" className={cn(COLUMNS, "border-b pb-2.5 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.1em] text-faint")}>
            <span role="columnheader">Account</span>
            <span role="columnheader" className="max-md:hidden">
              Chains
            </span>
            <span role="columnheader" className="text-right">
              To Akash
            </span>
            <span role="columnheader" className="text-right">
              From Akash
            </span>
            <span role="columnheader" className="text-right max-md:hidden">
              Last active
            </span>
          </div>
          {relayers.slice(0, rowCount).map(relayer => (
            <RelayerRow key={relayer.address} relayer={relayer} routes={routes} />
          ))}
        </div>
      )}
      {relayers && relayers.length > rowCount && <ShowMoreButton subject="relayers" onClick={() => setRowCount(rowCount + ROWS_PER_STEP)} />}
    </Panel>
  );
}

function RelayerRow({ relayer: { address, arrivals, departures, channels, lastActiveAt }, routes }: { relayer: Relayer; routes: ChainRoute[] }) {
  const now = useNow(60_000);
  const lastActive = Date.parse(lastActiveAt);
  const chains = channels.map(channel => {
    const route = routes.find(route => route.channel === channel);
    return route ? chainLabel(route) : channelName(channel);
  });

  return (
    <div role="row" className={cn(COLUMNS, "items-center border-b border-muted py-2.5 font-mono text-xs tabular-nums")}>
      <span role="cell" className="truncate">
        <AccountLink address={address} />
      </span>
      <span role="cell" className="truncate font-sans text-muted-foreground max-md:hidden">
        {[...new Set(chains)].join(", ")}
      </span>
      <span role="cell" className="text-right">
        {formatNumber(arrivals)}
      </span>
      <span role="cell" className="text-right">
        {formatNumber(departures)}
      </span>
      <span role="cell" title={formatDateTime(lastActive)} className="text-right text-muted-foreground max-md:hidden">
        {formatAgo(lastActive, now)}
      </span>
    </div>
  );
}
