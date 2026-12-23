"use client";
import { useState } from "react";

import { RelayersPanel } from "./RelayersPanel";
import { RoutesPanel } from "./RoutesPanel";
import { TrafficCards } from "./TrafficCards";
import { TransferHistoryPanel } from "./TransferHistoryPanel";
import { TransfersPanel } from "./TransfersPanel";

import { LoadError, Panel } from "@/components/stats/Panel";
import { SegmentedTabs } from "@/components/stats/Toggles";
import type { TrafficPeriod } from "@/lib/chainRoutes/chainRoutes";
import { TRAFFIC_PERIODS } from "@/lib/chainRoutes/chainRoutes";
import { formatDateTime } from "@/lib/statsFormat/statsFormat";
import { useChainRoutes } from "@/queries";

export function ChainsView() {
  const [period, setPeriod] = useState<TrafficPeriod>("month");
  const { data, isError, refetch } = useChainRoutes();

  return (
    <div className="flex flex-col gap-4 pt-7">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold leading-tight tracking-[-0.025em]">Connected chains</h1>
        <SegmentedTabs<TrafficPeriod> label="Period" options={TRAFFIC_PERIODS} value={period} onChange={setPeriod} />
      </div>

      {data === undefined && isError && (
        <Panel>
          <LoadError subject="the connected chains" onRetry={() => refetch()} />
        </Panel>
      )}
      {data === undefined && !isError && <div aria-busy aria-label="Loading the connected chains" className="h-96 animate-pulse rounded-lg bg-nested" />}
      {data === null && (
        <Panel className="px-6 py-10 text-center text-sm text-muted-foreground">The connected chains have not been read yet. Come back in a few minutes.</Panel>
      )}

      {data && (
        <>
          <TrafficCards routes={data.channels} period={period} />
          <RoutesPanel routes={data.channels} period={period} />
          <TransferHistoryPanel />
          <TransfersPanel routes={data.channels} />
          <RelayersPanel routes={data.channels} period={period} />
          <p className="max-w-3xl text-xs leading-relaxed text-muted-foreground">
            Any chain can call itself by a known name. One goes by its name here only when the public Cosmos chain registry lists the route, or when the known
            chain confirmed that its end leads to Akash. The others go by the id they give themselves. Whether routes work was last checked on{" "}
            {formatDateTime(Date.parse(data.checkedAt))}.
          </p>
        </>
      )}
    </div>
  );
}
