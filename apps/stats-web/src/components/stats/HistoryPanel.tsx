"use client";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";

import { LineChart } from "@/components/stats/LineChart";
import { LoadError, Panel, PanelTitle } from "@/components/stats/Panel";
import { RangePicker, SegmentedTabs } from "@/components/stats/Toggles";
import { toHistorySeries } from "@/lib/powerHistory/powerHistory";
import type { RangeKey } from "@/lib/series/series";
import { EMPTY_VALUE, formatLongDate } from "@/lib/statsFormat/statsFormat";
import { cn } from "@/lib/utils";

const CHART_HEIGHT = 240;

export interface HistoryMetric<Point> {
  key: string;
  label: string;
  valueOf: (point: Point) => number | null;
  format: (value: number) => string;
  /** For the narrow axis, where the unit has no room. */
  formatAxis?: (value: number) => string;
}

interface HistoryPanelProps<Point> {
  title: string;
  /** Completes "Couldn't load" and "Loading". */
  subject: string;
  metrics: Array<HistoryMetric<Point>>;
  range: RangeKey;
  onRangeChange: (range: RangeKey) => void;
  history: { data?: { startsOn: string | null; points: Point[] }; isError: boolean; isPlaceholderData: boolean; refetch: () => unknown };
  children?: ReactNode;
}

export function HistoryPanel<Point extends { day: string }>({ title, subject, metrics, range, onRangeChange, history, children }: HistoryPanelProps<Point>) {
  const [metricKey, setMetricKey] = useState(metrics[0].key);
  const metric = metrics.find(({ key }) => key === metricKey) ?? metrics[0];
  const { data, isError, isPlaceholderData, refetch } = history;
  const series = useMemo(() => data && toHistorySeries(data.points, metric.valueOf), [data, metric]);
  const latest = series?.at(-1);
  const hasChart = !!series && series.length > 1;
  const isLoading = (!data && !isError) || (isPlaceholderData && !hasChart);

  return (
    <Panel label={title} className="flex flex-col gap-4 px-5 py-5 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PanelTitle>{title}</PanelTitle>
        <RangePicker value={range} onChange={onRangeChange} />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-2xl font-semibold tabular-nums leading-none tracking-[-0.02em]">{latest ? metric.format(latest.value) : EMPTY_VALUE}</span>
        <SegmentedTabs label="Figure" options={metrics.map(({ key, label }) => ({ value: key, label }))} value={metricKey} onChange={setMetricKey} />
      </div>

      {!data && isError && <LoadError subject={subject} onRetry={() => refetch()} />}
      {isLoading && <div aria-busy aria-label={`Loading ${subject}`} className="h-60 animate-pulse rounded bg-nested" />}
      {series && !hasChart && !isLoading && <p className="py-10 text-center text-sm text-muted-foreground">There is no history to show for this period yet.</p>}
      {hasChart && (
        <div aria-busy={isPlaceholderData} className={cn(isPlaceholderData && "opacity-60")}>
          <LineChart series={series} minHeight={CHART_HEIGHT} formatValue={metric.format} formatAxisValue={metric.formatAxis ?? metric.format} />
        </div>
      )}

      <p className="text-xs leading-relaxed text-muted-foreground">
        {children}
        {data?.startsOn && ` The history starts on ${formatLongDate(Date.parse(data.startsOn))}.`}
      </p>
    </Panel>
  );
}
