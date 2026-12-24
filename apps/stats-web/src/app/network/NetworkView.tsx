"use client";
import { SettingGroupPanel } from "./SettingGroupPanel";
import { SoftwarePanel } from "./SoftwarePanel";

import { LoadError, Panel, StatCard } from "@/components/stats/Panel";
import { toSettingGroups } from "@/lib/networkSettings/networkSettings";
import { EMPTY_VALUE, formatAkt, formatDateTime, formatNumber, formatShare } from "@/lib/statsFormat/statsFormat";
import { useNetworkInfo } from "@/queries";
import type { NetworkInfo } from "@/services/explorer-api/explorer-api.service";

export function NetworkView() {
  const { data: info, isError, refetch } = useNetworkInfo();

  return (
    <div className="flex flex-col gap-4 pt-7">
      <h1 className="text-2xl font-semibold leading-tight tracking-[-0.025em]">Network</h1>

      {info === undefined && isError && (
        <Panel>
          <LoadError subject="the network's settings" onRetry={() => refetch()} />
        </Panel>
      )}
      {info === undefined && !isError && <div aria-busy aria-label="Loading the network's settings" className="h-96 animate-pulse rounded-lg bg-nested" />}
      {info === null && (
        <Panel className="px-6 py-10 text-center text-sm text-muted-foreground">
          The network&apos;s settings have not been read yet. Come back in a few minutes.
        </Panel>
      )}

      {info && (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatCard label="Supply" value={formatBonded(info.supply, info.bondDenom)} />
            <StatCard label="Staked" value={info.bondedRatio === null ? EMPTY_VALUE : formatShare(Number(info.bondedRatio))} />
            <StatCard label="Inflation" value={formatShare(Number(info.inflation))} />
            <StatCard label="Community pool" value={formatBonded(info.communityPool, info.bondDenom)} />
          </div>
          <SoftwarePanel software={info.software} />
          <div className="-mb-4 gap-4 lg:columns-2">
            {toSettingGroups(info.params).map(group => (
              <div key={group.title} className="break-inside-avoid pb-4">
                <SettingGroupPanel group={group} />
              </div>
            ))}
          </div>
          <p className="max-w-3xl text-xs leading-relaxed text-muted-foreground">
            The small name under each setting is the one the chain and its proposals use. Most settings only change by a vote. As of block{" "}
            {formatNumber(info.height)}, {formatDateTime(Date.parse(info.time))}.
          </p>
        </>
      )}
    </div>
  );
}

function formatBonded(coins: NetworkInfo["supply"], bondDenom: string) {
  return formatAkt(coins.find(({ denom }) => denom === bondDenom)?.amount ?? 0);
}
