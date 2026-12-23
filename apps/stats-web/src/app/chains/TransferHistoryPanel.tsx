import { useState } from "react";

import type { HistoryMetric } from "@/components/stats/HistoryPanel";
import { HistoryPanel } from "@/components/stats/HistoryPanel";
import { historyDaysOf } from "@/lib/powerHistory/powerHistory";
import type { RangeKey } from "@/lib/series/series";
import { formatCountTick } from "@/lib/statsFormat/statsFormat";
import { useChainTransferDays } from "@/queries";
import type { ChainTransferDaysPoint } from "@/services/explorer-api/explorer-api.service";

/** A point of a long period adds up several days, so each figure is given per day to stay comparable. */
const METRICS: Array<HistoryMetric<ChainTransferDaysPoint>> = [
  { key: "all", label: "All", valueOf: ({ arrivals, departures, dayCount }) => (arrivals + departures) / dayCount },
  { key: "arrivals", label: "To Akash", valueOf: ({ arrivals, dayCount }) => arrivals / dayCount },
  { key: "departures", label: "From Akash", valueOf: ({ departures, dayCount }) => departures / dayCount },
  { key: "failed", label: "Failed", valueOf: ({ failed, dayCount }) => failed / dayCount }
].map(metric => ({ ...metric, format: formatCountTick }));

export function TransferHistoryPanel({ channel }: { channel?: number }) {
  const [range, setRange] = useState<RangeKey>("90D");
  const history = useChainTransferDays({ channel, days: historyDaysOf(range) });

  return (
    <HistoryPanel title="Transfers per day" subject="the transfers per day" metrics={METRICS} range={range} onRangeChange={setRange} history={history}>
      Over a long period, each point of the graph is the daily average of a few days. A transfer that was refused or timed out counts as failed, and its tokens
      go back to the sender.
    </HistoryPanel>
  );
}
