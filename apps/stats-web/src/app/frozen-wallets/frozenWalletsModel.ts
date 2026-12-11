import type { GraphMetric } from "@/lib/graphMetrics/graphMetrics";
import { GRAPH_METRICS, graphMetricHref } from "@/lib/graphMetrics/graphMetrics";
import { percIncrease } from "@/lib/mathHelpers";
import { formatCompact, formatNumber, formatPercent, formatUsd } from "@/lib/statsFormat/statsFormat";
import type { FrozenWalletsDashboardData } from "@/types";
import { FrozenWalletsSnapshots, FrozenWalletsSnapshotsUrlParam } from "@/types/snapshots";

const HERO_SNAPSHOTS: string[] = [
  FrozenWalletsSnapshots.walletCount,
  FrozenWalletsSnapshots.totalUakt,
  FrozenWalletsSnapshots.unbondingUakt,
  FrozenWalletsSnapshots.heldUakt
];

export type FrozenWalletsHeroMetric = Pick<GraphMetric, "label" | "description" | "scale" | "formatValue" | "formatAxisValue"> & {
  key: string;
  graphPath: string;
  latestPointLabel: string;
};

export const FROZEN_WALLETS_HERO_METRICS: FrozenWalletsHeroMetric[] = GRAPH_METRICS.filter(
  metric => metric.kind === "frozen-wallets-graph" && HERO_SNAPSHOTS.includes(metric.snapshot)
).map(metric => ({
  key: metric.snapshot,
  label: metric.label,
  description: metric.description,
  graphPath: graphMetricHref(metric),
  latestPointLabel: "NOW",
  scale: metric.scale,
  formatValue: metric.formatValue,
  formatAxisValue: metric.formatAxisValue
}));

export type FrozenWalletsCard = {
  label: string;
  value: string;
  unit?: string;
  detail?: string;
  tooltip: string;
  graphPath: string;
  diffPercent?: number;
};

type AmountKey = "totalUakt" | "unbondingUakt" | "heldUakt" | "liquidUakt" | "stakedUakt";

const graphPathOf = (key: keyof typeof FrozenWalletsSnapshotsUrlParam) =>
  graphMetricHref({ kind: "frozen-wallets-graph", urlParam: FrozenWalletsSnapshotsUrlParam[key] });
const toAkt = (uakt: number) => uakt / 1e6;

type WalletCountKey = "walletCount" | "upgradeFrozenWalletCount" | "ownerFrozenWalletCount";

export function toFrozenWalletsSummaryCards(data: FrozenWalletsDashboardData | undefined, aktPrice: number): FrozenWalletsCard[] {
  const now = data?.now ?? undefined;
  const compare = data?.compare ?? undefined;
  const walletsCard = (label: string, key: WalletCountKey, tooltip: string): FrozenWalletsCard => ({
    label,
    value: formatNumber(now?.[key]),
    detail: now && compare ? formatWalletChange(now[key] - compare[key]) : undefined,
    tooltip,
    graphPath: graphPathOf(key),
    diffPercent: now && compare ? percIncrease(compare[key], now[key]) : undefined
  });

  return [
    walletsCard(
      "Frozen wallets",
      "walletCount",
      "Wallets frozen through the hold module, by their owner or by a network upgrade. A frozen wallet can no longer send or receive funds."
    ),
    walletsCard(
      "Frozen by upgrade",
      "upgradeFrozenWalletCount",
      "Wallets hit by an earlier compromise that a network upgrade froze, with no transaction from their owner"
    ),
    walletsCard("Frozen by owner", "ownerFrozenWalletCount", "Wallets whose owner sent the transaction that freezes them for good"),
    {
      label: "AKT frozen",
      value: formatCompact(now && toAkt(now.totalUakt)),
      unit: "AKT",
      detail: now && aktPrice > 0 ? formatUsd(toAkt(now.totalUakt) * aktPrice, { compact: true }) : undefined,
      tooltip: "AKT owned by frozen wallets: unbonding, held for them by the hold module, liquid and staked",
      graphPath: graphPathOf("totalUakt"),
      diffPercent: now && compare ? percIncrease(compare.totalUakt, now.totalUakt) : undefined
    }
  ];
}

export function toFrozenWalletsBreakdownCards(data: FrozenWalletsDashboardData | undefined): FrozenWalletsCard[] {
  const now = data?.now ?? undefined;
  const card = (label: string, key: Exclude<AmountKey, "totalUakt">, tooltip: string): FrozenWalletsCard => ({
    label,
    value: formatCompact(now && toAkt(now[key])),
    unit: "AKT",
    detail: now && now.totalUakt > 0 ? `${formatPercent((now[key] / now.totalUakt) * 100)} of frozen AKT` : undefined,
    tooltip,
    graphPath: graphPathOf(key)
  });

  return [
    card("Unbonding", "unbondingUakt", "AKT frozen wallets are unbonding. The hold module takes it once it unlocks."),
    card("Held by the hold module", "heldUakt", "Unbonded stake and staking rewards the hold module keeps for frozen wallets until they are claimed"),
    card("Liquid", "liquidUakt", "AKT sitting in the balances of frozen wallets, which they can no longer send"),
    card("Staked", "stakedUakt", "AKT frozen wallets still have delegated to validators")
  ];
}

function formatWalletChange(change: number) {
  if (change === 0) return "No change since yesterday";

  return `${change > 0 ? "+" : "−"}${formatNumber(Math.abs(change))} since yesterday`;
}
