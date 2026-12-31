"use client";
import { useMemo, useState } from "react";

import type { TokenOption } from "./AddressActivityView";

import { FilterSelect } from "@/components/stats/FilterSelect";
import { LineChart } from "@/components/stats/LineChart";
import { LoadError, Panel, PanelTitle } from "@/components/stats/Panel";
import { RangePicker } from "@/components/stats/Toggles";
import { UAKT_DENOM } from "@/config/denom.config";
import { formatCoin, toWholeUnits } from "@/lib/coins/coins";
import { historyDaysOf, toHistorySeries } from "@/lib/powerHistory/powerHistory";
import type { RangeKey } from "@/lib/series/series";
import { formatAxisAmount } from "@/lib/statsFormat/statsFormat";
import { cn } from "@/lib/utils";
import { useAddressBalanceDays, useTokenUnits } from "@/queries";

const CHART_HEIGHT = 240;

export function BalancePanel({ address, tokens }: { address: string; tokens: TokenOption[] }) {
  const units = useTokenUnits();
  const [denom, setDenom] = useState(UAKT_DENOM);
  const [range, setRange] = useState<RangeKey>("1Y");
  const { data, isError, isPlaceholderData, refetch } = useAddressBalanceDays(address, denom, historyDaysOf(range));
  const series = useMemo(() => data && toHistorySeries(data.points, ({ balance }) => Number(balance)), [data]);
  const latest = data?.points.at(-1);

  return (
    <Panel label="Balance over time" className="flex flex-col gap-4 px-5 py-5 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PanelTitle>Balance over time</PanelTitle>
        <RangePicker value={range} onChange={setRange} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-2xl font-semibold tabular-nums leading-none tracking-[-0.02em]">
          {data && formatCoin({ denom: data.denom, amount: latest?.balance ?? "0" }, units)}
        </span>
        <FilterSelect label="Token of the graph" options={tokens.map(({ denom, label }) => ({ value: denom, label }))} value={denom} onChange={setDenom} />
      </div>

      {!data && isError && <LoadError subject="the balance over time" onRetry={() => refetch()} />}
      {!data && !isError && <div aria-busy aria-label="Loading the balance over time" className="h-60 animate-pulse rounded bg-nested" />}
      {series && series.length < 2 && (
        <p className="py-10 text-center text-sm text-muted-foreground">
          {series.length === 0 ? "This address never held this token." : "The graph starts with the second day of activity."}
        </p>
      )}
      {data && series && series.length > 1 && (
        <div aria-busy={isPlaceholderData} className={cn(isPlaceholderData && "opacity-60")}>
          <LineChart
            series={series}
            minHeight={CHART_HEIGHT}
            formatValue={value => formatCoin({ denom: data.denom, amount: String(value) }, units)}
            formatAxisValue={value => formatAxisAmount(toWholeUnits({ denom: data.denom, amount: String(value) }, units))}
          />
        </div>
      )}
      <p className="text-xs leading-relaxed text-muted-foreground">
        What sat in the account at the end of each day. Stake, unbonding stake and unclaimed rewards are not part of it.
      </p>
    </Panel>
  );
}
