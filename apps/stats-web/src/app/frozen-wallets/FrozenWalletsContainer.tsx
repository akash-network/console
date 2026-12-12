"use client";
import { CustomTooltip } from "@akashnetwork/ui/components";
import { CircleQuestionMark } from "lucide-react";

import { HeroChartPanel } from "../(home)/HeroChartPanel";
import { StatsCard } from "../(home)/StatsCard";
import type { FrozenWalletsCard } from "./frozenWalletsModel";
import { FROZEN_WALLETS_HERO_METRICS, toFrozenWalletsBreakdownCards, toFrozenWalletsSummaryCards } from "./frozenWalletsModel";

import { LoadError, Panel } from "@/components/stats/Panel";
import { usePricing } from "@/context/PricingProvider";
import { useGraphSeries } from "@/hooks/useGraphSeries";
import { useNow } from "@/hooks/useNow";
import { formatAgo } from "@/lib/statsFormat/statsFormat";
import { useFrozenWalletsDashboardData } from "@/queries";

const FROZEN_WALLETS_REFRESH_INTERVAL_MS = 60_000;
const [WALLETS, FROZEN_AKT, UNBONDING_AKT, HELD_AKT] = FROZEN_WALLETS_HERO_METRICS;

export const FrozenWalletsContainer: React.FunctionComponent = () => {
  const now = useNow(FROZEN_WALLETS_REFRESH_INTERVAL_MS);
  const { data, isError, refetch } = useFrozenWalletsDashboardData({ refetchInterval: FROZEN_WALLETS_REFRESH_INTERVAL_MS });
  const { price } = usePricing();
  const seriesByMetric = {
    [WALLETS.key]: useGraphSeries(WALLETS.key, WALLETS.scale),
    [FROZEN_AKT.key]: useGraphSeries(FROZEN_AKT.key, FROZEN_AKT.scale),
    [UNBONDING_AKT.key]: useGraphSeries(UNBONDING_AKT.key, UNBONDING_AKT.scale),
    [HELD_AKT.key]: useGraphSeries(HELD_AKT.key, HELD_AKT.scale)
  };
  const updatedAt = data?.now ? new Date(data.now.date).getTime() : undefined;

  return (
    <div className="flex flex-col gap-4 pt-7">
      <div className="flex items-baseline justify-between gap-4">
        <div className="flex items-center gap-2">
          <h1 className="text-2xl font-semibold leading-tight tracking-[-0.025em]">Frozen wallets</h1>
          <CustomTooltip title={<FrozenWalletsExplainer />} className="max-w-sm p-4 text-[13px] leading-normal">
            <button type="button" aria-label="What a freeze means" className="-m-2 p-2 text-faint hover:text-muted-foreground">
              <CircleQuestionMark className="h-4 w-4" />
            </button>
          </CustomTooltip>
        </div>
        {updatedAt && <span className="font-mono text-[11px] uppercase tracking-[0.08em] text-faint">Updated {formatAgo(updatedAt, now)}</span>}
      </div>

      <HeroChartPanel metrics={FROZEN_WALLETS_HERO_METRICS} metricsLabel="Frozen wallets metric" seriesByMetric={seriesByMetric} />

      {isError && !data ? (
        <Panel>
          <LoadError subject="the frozen wallet totals" onRetry={() => refetch()} />
        </Panel>
      ) : (
        <>
          <FrozenWalletsCardGrid cards={toFrozenWalletsSummaryCards(data, price)} />
          <h2 className="pt-4 font-mono text-[11px] font-medium uppercase tracking-[0.1em] text-faint">Where the frozen AKT sits</h2>
          <FrozenWalletsCardGrid cards={toFrozenWalletsBreakdownCards(data)} />
        </>
      )}
    </div>
  );
};

function FrozenWalletsExplainer() {
  return (
    <div className="flex flex-col gap-2">
      <p>
        A freeze is permanent. Nobody, the owner included, can undo it or move the wallet&apos;s AKT again. Owners freeze a wallet whose key leaked, and a
        network upgrade froze the wallets exposed by an earlier compromise.
      </p>
      <p>
        A frozen wallet can still close its deployments and leases, and nothing else. Its staking rewards and the AKT it finishes unbonding go to the hold
        module, and a future governance proposal is meant to set up a claim that returns that AKT to owners. No claim exists yet, and AKT left in the wallet or
        still staked stays locked.
      </p>
      <p>Figures refresh every hour.</p>
    </div>
  );
}

function FrozenWalletsCardGrid({ cards }: { cards: FrozenWalletsCard[] }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map(card => (
        <StatsCard
          key={card.label}
          text={card.label}
          number={
            <>
              {card.value}
              {card.unit && <span className="ml-1 text-sm">{card.unit}</span>}
            </>
          }
          subNumber={<div className="text-sm font-normal text-muted-foreground">{card.detail ?? " "}</div>}
          tooltip={card.tooltip}
          graphPath={card.graphPath}
          diffPercent={card.diffPercent}
        />
      ))}
    </div>
  );
}
