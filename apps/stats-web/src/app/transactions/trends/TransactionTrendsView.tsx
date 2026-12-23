"use client";
import { useState } from "react";

import { TransactionsHeader } from "../TransactionsHeader";
import { MessageKindsPanel } from "./MessageKindsPanel";

import type { HistoryMetric } from "@/components/stats/HistoryPanel";
import { HistoryPanel } from "@/components/stats/HistoryPanel";
import { historyDaysOf } from "@/lib/powerHistory/powerHistory";
import type { RangeKey } from "@/lib/series/series";
import { formatAkt, formatCompact, formatNumber, formatShare } from "@/lib/statsFormat/statsFormat";
import { averageFee, dailyFees, dailyTransactions, failedShare } from "@/lib/transactionTrends/transactionTrends";
import { useTransactionDays } from "@/queries";
import type { TransactionDaysPoint } from "@/services/explorer-api/explorer-api.service";

const METRICS: Array<HistoryMetric<TransactionDaysPoint>> = [
  { key: "transactions", label: "Transactions", valueOf: dailyTransactions, format: formatNumber, formatAxis: formatCompact },
  { key: "failed", label: "Failed", valueOf: failedShare, format: formatShare },
  { key: "fees", label: "Fees", valueOf: dailyFees, format: formatAkt },
  { key: "averageFee", label: "Average fee", valueOf: averageFee, format: formatAkt }
];

export function TransactionTrendsView() {
  const [range, setRange] = useState<RangeKey>("1Y");
  const days = historyDaysOf(range);
  const history = useTransactionDays(days);

  return (
    <div className="flex flex-col gap-4 pt-7">
      <TransactionsHeader current="trends" />
      <HistoryPanel title="Transactions per day" subject="the transactions per day" metrics={METRICS} range={range} onRangeChange={setRange} history={history}>
        Over a long period, each point of the graph is the daily average of a few days. Failed is the share of transactions that the chain included but could
        not carry out. They pay their fee too. Fees in other tokens than AKT are left out.
      </HistoryPanel>
      <MessageKindsPanel days={days} />
    </div>
  );
}
