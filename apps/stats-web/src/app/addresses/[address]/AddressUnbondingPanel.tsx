"use client";
import { Link } from "@/components/Link/Link";
import { Panel, PanelTitle } from "@/components/stats/Panel";
import { UAKT_DENOM } from "@/config/denom.config";
import { useNow } from "@/hooks/useNow";
import { formatCoin } from "@/lib/coins/coins";
import { formatDateTime, formatDuration } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import type { AddressHoldings } from "@/services/explorer-api/explorer-api.service";

const CLOCK_MS = 30_000;

export function AddressUnbondingPanel({ unbondings }: { unbondings: AddressHoldings["unbondings"] }) {
  const now = useNow(CLOCK_MS);

  return (
    <Panel label="Unbonding" className="flex flex-col gap-3 px-5 py-5 sm:px-6">
      <div className="flex flex-col gap-1.5">
        <PanelTitle>Unbonding</PanelTitle>
        <p className="text-xs text-muted-foreground">Stake on its way back. It earns nothing and can be spent from the date shown.</p>
      </div>
      <ul aria-label="Unbonding stake" className="flex flex-col">
        {unbondings.map(({ validator, creationHeight, completionTime, amount }) => (
          <li
            key={`${validator.operatorAddress}-${creationHeight}-${completionTime}`}
            className="flex flex-wrap items-baseline justify-between gap-x-5 gap-y-1 border-b border-muted py-2.5 text-xs last:border-b-0 last:pb-0"
          >
            <span className="flex min-w-0 flex-col gap-1">
              <span className="font-mono tabular-nums">{formatCoin({ denom: UAKT_DENOM, amount })}</span>
              <span className="truncate text-muted-foreground">
                from{" "}
                <Link href={UrlService.validator(validator.operatorAddress)} className="text-foreground hover:text-akash hover:no-underline">
                  {validator.moniker ?? validator.operatorAddress}
                </Link>
              </span>
            </span>
            <span className="flex flex-col items-end gap-1">
              <span>{toTimeLeft(Date.parse(completionTime), now)}</span>
              <span className="text-muted-foreground">{formatDateTime(Date.parse(completionTime))}</span>
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function toTimeLeft(releasedAt: number, now: number) {
  return releasedAt > now ? `in ${formatDuration((releasedAt - now) / 1000)}` : "with the next block";
}
