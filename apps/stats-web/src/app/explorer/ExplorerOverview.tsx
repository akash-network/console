"use client";
import { ProposalsPanel } from "./ProposalsPanel";
import { TopValidatorsPanel } from "./TopValidatorsPanel";

import { LatestBlocksPanel, LatestTransactionsPanel } from "@/app/(home)/BlockchainPanels";
import { StatCard } from "@/components/stats/Panel";
import { usePricing } from "@/context/PricingProvider";
import { averageBlockTimeSeconds } from "@/lib/chainActivity/chainActivity";
import { toChainStatCards } from "@/lib/chainStatsSummary";
import { useBlocks, useDashboardData } from "@/queries";

const BLOCK_TIME_SAMPLE_SIZE = 100;
const REFRESH_INTERVAL_MS = 30_000;

export function ExplorerOverview() {
  const { price } = usePricing();
  const { data: dashboardData } = useDashboardData({ refetchInterval: REFRESH_INTERVAL_MS });
  const { data: blocks } = useBlocks(BLOCK_TIME_SAMPLE_SIZE, { refetchInterval: REFRESH_INTERVAL_MS });
  const statCards = toChainStatCards({
    chainStats: dashboardData?.chainStats,
    aktPrice: price,
    blockTimeSeconds: blocks && averageBlockTimeSeconds(blocks)
  });

  return (
    <div className="flex flex-col gap-4 pt-7">
      <h1 className="text-2xl font-semibold leading-tight tracking-[-0.025em]">Explorer</h1>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
        {statCards.map(card => (
          <StatCard key={card.label} {...card} />
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <LatestBlocksPanel />
        <LatestTransactionsPanel />
        <ProposalsPanel />
        <TopValidatorsPanel />
      </div>
    </div>
  );
}
