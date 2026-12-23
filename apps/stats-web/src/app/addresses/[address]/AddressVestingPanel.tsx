"use client";
import { MeterBar, Panel, PanelTitle } from "@/components/stats/Panel";
import { useNow } from "@/hooks/useNow";
import { toReleasedShare, toVestingReleases } from "@/lib/addressHoldings/addressHoldings";
import { formatCoins } from "@/lib/coins/coins";
import { formatDuration, formatLongDate } from "@/lib/statsFormat/statsFormat";
import { cn } from "@/lib/utils";
import { useTokenUnits } from "@/queries";
import type { AddressVesting } from "@/services/explorer-api/explorer-api.service";

const CLOCK_MS = 30_000;

export function AddressVestingPanel({ vesting }: { vesting: AddressVesting }) {
  const now = useNow(CLOCK_MS);
  const units = useTokenUnits();
  const releases = toVestingReleases(vesting, now);
  const isOver = vesting.unreleased.length === 0;

  return (
    <Panel label="Vesting" className="flex flex-col gap-4 px-5 py-5 sm:px-6">
      <div className="flex flex-col gap-1.5">
        <PanelTitle>Vesting</PanelTitle>
        <p className="text-xs text-muted-foreground">
          {isOver
            ? `All ${formatCoins(vesting.original, units)} have been released.`
            : `${formatCoins(vesting.unreleased, units)} of ${formatCoins(vesting.original, units)} still held back.`}{" "}
          {!isOver && scheduleText(vesting)}
        </p>
      </div>

      {!isOver && vesting.kind !== "permanent" && <MeterBar percent={toReleasedShare(vesting) * 100} fillClassName="bg-emerald-500" />}

      {releases.length > 0 && (
        <ul aria-label="Vesting releases" className="flex flex-col">
          {releases.map(({ time, coins, isReleased }) => (
            <li
              key={time}
              className={cn(
                "grid grid-cols-[96px_minmax(0,1fr)_auto] gap-x-4 border-b border-muted py-2.5 text-xs last:border-b-0 last:pb-0",
                isReleased && "text-muted-foreground"
              )}
            >
              <span>{formatLongDate(time)}</span>
              <span className="font-mono tabular-nums">{formatCoins(coins, units)}</span>
              <span>{isReleased ? "Released" : `in ${formatDuration((time - now) / 1000)}`}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function scheduleText({ kind, startTime, endTime }: AddressVesting) {
  if (kind === "permanent") return "They can be staked but never spent.";
  if (kind === "continuous" && startTime && endTime) {
    return `They unlock a little with every block, from ${formatLongDate(Date.parse(startTime))} to ${formatLongDate(Date.parse(endTime))}.`;
  }

  return "They can be staked before they are released.";
}
