"use client";
import type { ReactNode } from "react";
import { useState } from "react";

import { RelayersPanel } from "../RelayersPanel";
import { RouteStatusLabel } from "../RouteStatusLabel";
import { TrafficCards } from "../TrafficCards";
import { TransferHistoryPanel } from "../TransferHistoryPanel";
import { TransfersPanel } from "../TransfersPanel";

import { Link } from "@/components/Link/Link";
import { LoadError, Panel, PanelTitle } from "@/components/stats/Panel";
import { SegmentedTabs } from "@/components/stats/Toggles";
import type { TrafficPeriod } from "@/lib/chainRoutes/chainRoutes";
import { chainLabel, channelName, lastUsedAt, ROUTE_STATUS_REASONS, toRouteStatus, TRAFFIC_PERIODS } from "@/lib/chainRoutes/chainRoutes";
import { EMPTY_VALUE, formatDateTime, formatNumber } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { useChainRoutes } from "@/queries";
import type { ChainRoute } from "@/services/explorer-api/explorer-api.service";

export function ChainRouteView({ channel }: { channel: number }) {
  const [period, setPeriod] = useState<TrafficPeriod>("month");
  const { data, isError, refetch } = useChainRoutes();
  const route = data?.channels.find(route => route.channel === channel);

  return (
    <div className="flex flex-col gap-4 pt-7">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1.5">
          <Link href={UrlService.chains()} className="w-fit text-xs text-muted-foreground">
            Connected chains
          </Link>
          <h1 className="flex flex-wrap items-baseline gap-x-3 text-2xl font-semibold leading-tight tracking-[-0.025em]">
            {route ? chainLabel(route) : channelName(channel)}
            {route && <span className="text-base font-normal tracking-normal text-muted-foreground">{channelName(channel)}</span>}
          </h1>
        </div>
        {route && <SegmentedTabs<TrafficPeriod> label="Period" options={TRAFFIC_PERIODS} value={period} onChange={setPeriod} />}
      </div>

      {data === undefined && isError && (
        <Panel>
          <LoadError subject="this route" onRetry={() => refetch()} />
        </Panel>
      )}
      {data === undefined && !isError && <div aria-busy aria-label="Loading the route" className="h-96 animate-pulse rounded-lg bg-nested" />}
      {data !== undefined && !route && (
        <Panel className="px-6 py-10 text-center text-sm text-muted-foreground">
          {data ? "There is no such route on Akash." : "The connected chains have not been read yet. Come back in a few minutes."}
        </Panel>
      )}

      {data && route && (
        <>
          <TrafficCards routes={[route]} period={period} />
          <RouteFactsPanel route={route} checkedAt={data.checkedAt} />
          <TransferHistoryPanel channel={channel} />
          <TransfersPanel routes={data.channels} channel={channel} />
          <RelayersPanel routes={data.channels} period={period} channel={channel} />
        </>
      )}
    </div>
  );
}

function RouteFactsPanel({ route, checkedAt }: { route: ChainRoute; checkedAt: string }) {
  const { chainName, chainId, channel, counterpartyChannel, client, waiting } = route;
  const status = toRouteStatus(route);
  const lastUse = lastUsedAt(route);

  return (
    <Panel label="Details" className="flex flex-col gap-4 px-5 py-5 sm:px-6">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <PanelTitle>Details</PanelTitle>
        <RouteStatusLabel status={status} />
      </div>
      <p className="max-w-3xl text-[13px] text-muted-foreground">
        {ROUTE_STATUS_REASONS[status]}
        {!chainName && chainId && ` The other chain calls itself ${chainId}, which nobody confirmed. Any chain can take that id.`}
      </p>
      <dl className="flex flex-col gap-3 text-[13px]">
        <Fact label="Chain id">{chainId ?? EMPTY_VALUE}</Fact>
        <Fact label="Channel on Akash">{channelName(channel)}</Fact>
        <Fact label="Channel on the other chain">{counterpartyChannel ?? "None"}</Fact>
        <Fact label="Light client on Akash">{client}</Fact>
        <Fact label="Last used">{lastUse === undefined ? "Never" : formatDateTime(lastUse)}</Fact>
        <Fact label="Transfers on their way">{formatNumber(waiting)}</Fact>
        <Fact label="Last checked">{formatDateTime(Date.parse(checkedAt))}</Fact>
      </dl>
    </Panel>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 sm:grid-cols-[190px_minmax(0,1fr)] sm:gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-all font-mono text-xs leading-relaxed">{children}</dd>
    </div>
  );
}
