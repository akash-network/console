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
      "Wallets frozen through the hold module, by their owner or by a network upgrade. A freeze is permanent: the wallet can never send AKT again, and transfers to it are rejected."
    ),
    walletsCard(
      "Frozen by upgrade",
      "upgradeFrozenWalletCount",
      "Wallets exposed by an earlier compromise that a network upgrade froze, with no transaction from their owner"
    ),
    walletsCard("Frozen by owner", "ownerFrozenWalletCount", "Wallets whose owner sent the transaction that freezes them. It can't be undone."),
    {
      label: "AKT frozen",
      value: formatCompact(now && toAkt(now.totalUakt)),
      unit: "AKT",
      detail: now && aktPrice > 0 ? formatUsd(toAkt(now.totalUakt) * aktPrice, { compact: true }) : undefined,
      tooltip:
        "Everything frozen wallets own: unbonding, held by the hold module, liquid and staked. Held AKT, and unbonding AKT once it unlocks, is meant to go back to owners through a claim a future governance proposal will set up. Liquid and staked AKT stays locked.",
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
    card("Unbonding", "unbondingUakt", "AKT frozen wallets are unbonding. Once it unlocks, the hold module takes it and keeps it for a future claim."),
    card(
      "Held by the hold module",
      "heldUakt",
      "Staking rewards and unbonded AKT the hold module keeps for frozen wallets. A future governance proposal is meant to set up a claim that returns it to owners. No claim exists yet."
    ),
    card("Liquid", "liquidUakt", "AKT in the balances of frozen wallets. It can never be sent, and the planned claim only covers held AKT."),
    card("Staked", "stakedUakt", "AKT frozen wallets still have delegated to validators. They can't undelegate it, and its rewards go to the hold module.")
  ];
}

function formatWalletChange(change: number) {
  if (change === 0) return "No change since yesterday";

  return `${change > 0 ? "+" : "−"}${formatNumber(Math.abs(change))} since yesterday`;
}
