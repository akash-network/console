"use client";
import { useState } from "react";

import { ValidatorsHeader } from "../ValidatorsHeader";

import type { HistoryMetric } from "@/components/stats/HistoryPanel";
import { HistoryPanel } from "@/components/stats/HistoryPanel";
import { historyDaysOf } from "@/lib/powerHistory/powerHistory";
import type { RangeKey } from "@/lib/series/series";
import { formatCompact, formatCountTick, formatNumber, formatShare } from "@/lib/statsFormat/statsFormat";
import { usePowerHistory } from "@/queries";
import type { NetworkPowerPoint } from "@/services/explorer-api/explorer-api.service";

const SHARE_METRICS: Array<HistoryMetric<NetworkPowerPoint>> = [
  { key: "top10", label: "Largest 10", valueOf: ({ top10 }) => top10, format: formatShare },
  { key: "top5", label: "Largest 5", valueOf: ({ top5 }) => top5, format: formatShare },
  { key: "top1", label: "Largest", valueOf: ({ top1 }) => top1, format: formatShare }
];
const SET_METRICS: Array<HistoryMetric<NetworkPowerPoint>> = [
  { key: "validatorsToHalt", label: "Enough to halt", valueOf: ({ validatorsToHalt }) => validatorsToHalt, format: formatNumber, formatAxis: formatCountTick },
  { key: "validators", label: "Active validators", valueOf: ({ validators }) => validators, format: formatNumber, formatAxis: formatCountTick },
  { key: "power", label: "Bonded AKT", valueOf: ({ power }) => power, format: power => `${formatCompact(power)} AKT`, formatAxis: formatCompact }
];

export function ConcentrationView() {
  const [range, setRange] = useState<RangeKey>("1Y");
  const history = usePowerHistory(historyDaysOf(range));

  return (
    <div className="flex flex-col gap-4 pt-7">
      <ValidatorsHeader current="concentration" />
      <HistoryPanel
        subject="the voting power history"
        title="Share of the largest validators"
        metrics={SHARE_METRICS}
        range={range}
        onRangeChange={setRange}
        history={history}
      >
        The part of all voting power that the largest validators of each day held together.
      </HistoryPanel>
      <HistoryPanel subject="the voting power history" title="Active set" metrics={SET_METRICS} range={range} onRangeChange={setRange} history={history}>
        Enough to halt is the fewest validators that together hold a third of the voting power. The chain stops when that many go offline.
      </HistoryPanel>
    </div>
  );
}
