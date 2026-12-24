import { useMemo, useState } from "react";

import { RouteStatusLabel } from "./RouteStatusLabel";

import { Link } from "@/components/Link/Link";
import { Panel } from "@/components/stats/Panel";
import { ShowMoreButton } from "@/components/stats/ShowMoreButton";
import { SegmentedTabs } from "@/components/stats/Toggles";
import { useNow } from "@/hooks/useNow";
import type { TrafficPeriod } from "@/lib/chainRoutes/chainRoutes";
import { chainLabel, channelName, isUsable, lastUsedAt, searchRoutes, sortRoutes, toRouteStatus } from "@/lib/chainRoutes/chainRoutes";
import { formatAgo, formatDateTime, formatNumber, formatUsdValue } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { cn } from "@/lib/utils";
import type { ChainRoute, RouteTraffic } from "@/services/explorer-api/explorer-api.service";

const ROWS_PER_STEP = 25;
const COLUMNS = "grid grid-cols-[minmax(0,1fr)_88px_88px] gap-x-3 md:grid-cols-[minmax(0,1fr)_110px_minmax(0,0.7fr)_minmax(0,0.7fr)_80px_90px] md:gap-x-5";

type RouteGroup = "usable" | "unusable";

export function RoutesPanel({ routes, period }: { routes: ChainRoute[]; period: TrafficPeriod }) {
  const [group, setGroup] = useState<RouteGroup>("usable");
  const [search, setSearch] = useState("");
  const [rowCount, setRowCount] = useState(ROWS_PER_STEP);
  const sorted = useMemo(() => sortRoutes(routes), [routes]);
  const usable = sorted.filter(isUsable);
  const unusable = sorted.filter(route => !isUsable(route));
  const found = searchRoutes(group === "usable" ? usable : unusable, search);

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs<RouteGroup>
          label="Group of routes"
          options={[
            { value: "usable", label: `Open ${formatNumber(usable.length)}` },
            { value: "unusable", label: `Not working ${formatNumber(unusable.length)}` }
          ]}
          value={group}
          onChange={setGroup}
        />
        <input
          type="search"
          value={search}
          onChange={event => setSearch(event.target.value)}
          aria-label="Search chains"
          placeholder="Search by chain or channel"
          className="h-8 w-full rounded-md border bg-card px-3 text-xs outline-none placeholder:text-faint focus:border-akash focus:ring-[3px] focus:ring-akash/20 sm:w-64"
        />
      </div>

      <Panel label="Routes" className="flex flex-col gap-4 px-4 pb-4 pt-2 sm:px-6">
        <div role="table" aria-label="Routes">
          <div
            role="row"
            className={cn(COLUMNS, "border-b pb-2.5 pt-3.5 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.1em] text-faint")}
          >
            <span role="columnheader">Chain</span>
            <span role="columnheader" className="max-md:hidden">
              Status
            </span>
            <span role="columnheader" className="text-right">
              To Akash
            </span>
            <span role="columnheader" className="text-right">
              From Akash
            </span>
            <span role="columnheader" className="text-right max-md:hidden">
              Waiting
            </span>
            <span role="columnheader" className="text-right max-md:hidden">
              Last used
            </span>
          </div>
          {found.length === 0 && <p className="py-10 text-center text-sm text-muted-foreground">No route matches.</p>}
          {found.slice(0, rowCount).map(route => (
            <RouteRow key={route.channel} route={route} period={period} />
          ))}
        </div>
        {found.length > rowCount && <ShowMoreButton subject="routes" onClick={() => setRowCount(rowCount + ROWS_PER_STEP)} />}
      </Panel>
    </>
  );
}

function RouteRow({ route, period }: { route: ChainRoute; period: TrafficPeriod }) {
  const now = useNow(60_000);
  const lastUse = lastUsedAt(route);

  return (
    <div role="row" className={cn(COLUMNS, "items-center border-b border-muted py-2.5 font-mono text-xs tabular-nums")}>
      <span role="cell" className="flex min-w-0 flex-col gap-1 font-sans">
        <Link
          href={UrlService.chain(route.channel)}
          className={cn("truncate text-foreground hover:text-akash hover:no-underline", route.chainName ? "font-medium" : "font-mono")}
        >
          {chainLabel(route)}
        </Link>
        <span className="truncate text-[11px] text-faint">{channelName(route.channel)}</span>
      </span>
      <span role="cell" className="font-sans max-md:hidden">
        <RouteStatusLabel status={toRouteStatus(route)} />
      </span>
      <TrafficCell traffic={route.arrivals[period]} />
      <TrafficCell traffic={route.departures[period]} />
      <span role="cell" className="text-right text-muted-foreground max-md:hidden">
        {formatNumber(route.waiting)}
      </span>
      <span role="cell" className="text-right text-muted-foreground max-md:hidden" title={lastUse === undefined ? undefined : formatDateTime(lastUse)}>
        {lastUse === undefined ? "Never" : formatAgo(lastUse, now)}
      </span>
    </div>
  );
}

function TrafficCell({ traffic: { transfers, valueUsd } }: { traffic: RouteTraffic }) {
  return (
    <span role="cell" className="flex min-w-0 flex-col gap-1 text-right">
      <span className={cn(transfers === 0 && "text-faint")}>{formatNumber(transfers)}</span>
      {transfers > 0 && <span className="truncate text-[11px] text-faint">{formatUsdValue(valueUsd)}</span>}
    </span>
  );
}
