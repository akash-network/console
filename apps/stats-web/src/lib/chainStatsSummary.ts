import { EMPTY_VALUE, formatCompact, formatNumber, formatPercent, formatUsd, formatUsdPrice } from "@/lib/statsFormat/statsFormat";
import type { DashboardData } from "@/types";

const UAKT_PER_AKT = 1_000_000;

export function toChainStatCards(input: { chainStats: DashboardData["chainStats"] | undefined; aktPrice: number; blockTimeSeconds: number | undefined }) {
  const { chainStats, aktPrice, blockTimeSeconds } = input;
  const supply = chainStats && chainStats.totalSupply / UAKT_PER_AKT;
  const bonded = chainStats && chainStats.bondedTokens / UAKT_PER_AKT;

  return [
    { label: "AKT price", value: formatUsdPrice(aktPrice || undefined) },
    { label: "Market cap", value: formatUsd(supply && aktPrice ? supply * aktPrice : undefined, { compact: true }) },
    { label: "Block height", value: formatNumber(chainStats?.height) },
    { label: "Block time", value: blockTimeSeconds === undefined ? EMPTY_VALUE : `${blockTimeSeconds.toFixed(1)}s` },
    { label: "Total transactions", value: formatCompact(chainStats?.transactionCount) },
    { label: "Staking APR", value: formatPercent(chainStats?.stakingAPR === undefined ? undefined : chainStats.stakingAPR * 100) },
    { label: "Inflation", value: formatPercent(chainStats && chainStats.inflation * 100) },
    { label: "Bonded", value: bonded !== undefined && supply ? `${formatCompact(bonded)} AKT · ${formatPercent((bonded / supply) * 100)}` : EMPTY_VALUE },
    { label: "Community pool", value: chainStats ? `${formatCompact(chainStats.communityPool / UAKT_PER_AKT)} AKT` : EMPTY_VALUE }
  ];
}
