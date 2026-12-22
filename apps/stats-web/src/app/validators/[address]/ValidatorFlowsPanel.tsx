"use client";
import { useState } from "react";

import { Link } from "@/components/Link/Link";
import { Eyebrow, LoadError, Panel, PanelTitle } from "@/components/stats/Panel";
import { SegmentedTabs } from "@/components/stats/Toggles";
import type { FlowBar } from "@/lib/stakeFlows/stakeFlows";
import { toFlowBars } from "@/lib/stakeFlows/stakeFlows";
import { formatAkt, formatAktChange } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { cn } from "@/lib/utils";
import { useValidatorStakeFlows } from "@/queries";

const BAR_COUNT = 8;
const PERIODS = [
  { value: "1", label: "24 hours" },
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" }
] as const;
type Period = (typeof PERIODS)[number]["value"];

export function ValidatorFlowsPanel({ operatorAddress }: { operatorAddress: string }) {
  const [period, setPeriod] = useState<Period>("30");
  const { data: flows, isError, isPlaceholderData, refetch } = useValidatorStakeFlows(operatorAddress, Number(period));
  const bars = flows && toFlowBars(flows.validators, BAR_COUNT);

  return (
    <Panel label="Stake flow" className="flex flex-col gap-5 px-5 py-5 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PanelTitle>Stake flow</PanelTitle>
        <SegmentedTabs<Period> label="Period" options={[...PERIODS]} value={period} onChange={setPeriod} />
      </div>

      {!flows && isError && <LoadError subject="the stake flow" onRetry={() => refetch()} />}
      {!flows && !isError && <div aria-busy aria-label="Loading the stake flow" className="h-60 animate-pulse rounded bg-nested" />}

      {flows && bars && (
        <div aria-busy={isPlaceholderData} className={cn("flex flex-col gap-5", isPlaceholderData && "opacity-60")}>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-3">
            <Figure label="Net change" value={formatAktChange(flows.net)} isStrong />
            <Figure label="Delegated" value={formatAkt(flows.delegated)} />
            <Figure label="Undelegated" value={formatAkt(flows.undelegated)} />
            <Figure label="Undelegation cancelled" value={formatAkt(flows.undelegationCancelled)} />
            <Figure label="From other validators" value={formatAkt(flows.redelegatedIn)} />
            <Figure label="To other validators" value={formatAkt(flows.redelegatedOut)} />
          </dl>

          <div className="flex flex-col gap-3 border-t pt-4">
            <Eyebrow className="text-[10px]">Net flow with other validators</Eyebrow>
            {bars.length === 0 && <p className="text-sm text-muted-foreground">No stake moved between this validator and another one.</p>}
            {bars.length > 0 && (
              <ul aria-label="Net flow with other validators" className="flex flex-col gap-2.5">
                {bars.map(bar => (
                  <FlowRow key={bar.key} bar={bar} />
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </Panel>
  );
}

function Figure({ label, value, isStrong }: { label: string; value: string; isStrong?: boolean }) {
  return (
    <div className="flex flex-col gap-1.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("font-mono text-sm tabular-nums", isStrong && "font-semibold")}>{value}</dd>
    </div>
  );
}

function FlowRow({ bar: { label, operatorAddress, netUakt, width } }: { bar: FlowBar }) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_96px_104px] items-center gap-x-3 text-xs sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_112px] sm:gap-x-5">
      <span className="truncate font-medium" title={label}>
        {operatorAddress ? (
          <Link href={UrlService.validator(operatorAddress)} className="text-foreground hover:text-akash hover:no-underline">
            {label}
          </Link>
        ) : (
          <span className="text-muted-foreground">{label}</span>
        )}
      </span>
      <span aria-hidden className="grid h-2.5 grid-cols-2">
        <span className="flex justify-end border-r border-border-strong">
          {netUakt < 0 && <span className="h-full rounded-l-sm bg-akash" style={{ width: `${width * 100}%` }} />}
        </span>
        <span className="flex">{netUakt > 0 && <span className="h-full rounded-r-sm bg-emerald-500" style={{ width: `${width * 100}%` }} />}</span>
      </span>
      <span className="text-right font-mono tabular-nums">{formatAktChange(netUakt)}</span>
    </li>
  );
}
