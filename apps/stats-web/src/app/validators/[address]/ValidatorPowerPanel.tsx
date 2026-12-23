"use client";
import { useState } from "react";

import type { PowerMetric } from "../PowerHistoryPanel";
import { PowerHistoryPanel } from "../PowerHistoryPanel";

import { historyDaysOf } from "@/lib/powerHistory/powerHistory";
import type { RangeKey } from "@/lib/series/series";
import { formatCompact, formatShare } from "@/lib/statsFormat/statsFormat";
import { useValidatorPowerHistory } from "@/queries";
import type { ValidatorPowerPoint } from "@/services/explorer-api/explorer-api.service";

const METRICS: Array<PowerMetric<ValidatorPowerPoint>> = [
  { key: "power", label: "AKT", valueOf: ({ power }) => power, format: power => `${formatCompact(power)} AKT`, formatAxis: formatCompact },
  { key: "share", label: "Share", valueOf: ({ share }) => share, format: formatShare }
];

export function ValidatorPowerPanel({ operatorAddress }: { operatorAddress: string }) {
  const [range, setRange] = useState<RangeKey>("1Y");
  const history = useValidatorPowerHistory(operatorAddress, historyDaysOf(range));

  return (
    <PowerHistoryPanel title="Voting power over time" metrics={METRICS} range={range} onRangeChange={setRange} history={history}>
      Voting power is the stake that counts, so it is zero while the validator is outside the active set.
    </PowerHistoryPanel>
  );
}
