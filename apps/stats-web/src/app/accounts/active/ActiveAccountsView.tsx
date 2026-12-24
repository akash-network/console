"use client";
import { useState } from "react";

import { AccountsHeader } from "../AccountsHeader";

import type { HistoryMetric } from "@/components/stats/HistoryPanel";
import { HistoryPanel } from "@/components/stats/HistoryPanel";
import { historyDaysOf } from "@/lib/powerHistory/powerHistory";
import type { RangeKey } from "@/lib/series/series";
import { formatCountTick, formatNumber } from "@/lib/statsFormat/statsFormat";
import { useActiveAccounts } from "@/queries";
import type { ActiveAccountsPoint } from "@/services/explorer-api/explorer-api.service";

const METRICS: Array<HistoryMetric<ActiveAccountsPoint>> = [
  { key: "daily", label: "Daily", valueOf: ({ daily }) => daily, format: formatNumber, formatAxis: formatCountTick },
  { key: "weekly", label: "Weekly", valueOf: ({ weekly }) => weekly, format: formatNumber, formatAxis: formatCountTick },
  { key: "monthly", label: "Monthly", valueOf: ({ monthly }) => monthly, format: formatNumber, formatAxis: formatCountTick },
  { key: "firstSeen", label: "New", valueOf: ({ firstSeen }) => firstSeen, format: formatNumber, formatAxis: formatCountTick }
];

export function ActiveAccountsView() {
  const [range, setRange] = useState<RangeKey>("1Y");
  const history = useActiveAccounts(historyDaysOf(range));

  return (
    <div className="flex flex-col gap-4 pt-7">
      <AccountsHeader current="active" />
      <HistoryPanel title="Active accounts" subject="the active accounts" metrics={METRICS} range={range} onRangeChange={setRange} history={history}>
        An account is active when it signs a transaction, so receiving tokens doesn&apos;t count. Weekly and monthly cover the 7 and 30 days up to each day, and
        an account counts once however often it signs. New are the accounts that never signed before, added up between the points of the graph.
      </HistoryPanel>
    </div>
  );
}
