"use client";
import { Link } from "@/components/Link/Link";
import { Eyebrow, Panel } from "@/components/stats/Panel";
import { UAKT_DENOM } from "@/config/denom.config";
import { usePricing } from "@/context/PricingProvider";
import { useNow } from "@/hooks/useNow";
import type { HoldingPart, TokenRow } from "@/lib/addressHoldings/addressHoldings";
import { sumUsd, toHoldingShares, toUsd } from "@/lib/addressHoldings/addressHoldings";
import { formatCoin } from "@/lib/coins/coins";
import { formatAgo, formatNumber, formatShare, formatUsdAmount } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { cn } from "@/lib/utils";
import type { AddressHoldings } from "@/services/explorer-api/explorer-api.service";

const PART_COLORS: Record<HoldingPart, string> = {
  available: "bg-[#257de0] dark:bg-[#338ced]",
  delegated: "bg-[#f47230] dark:bg-[#e76624]",
  unbonding: "bg-[#00b894] dark:bg-[#00a888]",
  rewards: "bg-[#f2a600] dark:bg-[#d28e05]",
  commission: "bg-[#ee7fac] dark:bg-[#e24d8b]",
  vesting: "bg-[#008a17] dark:bg-[#0aac23]"
};

const COLUMNS = "grid grid-cols-[minmax(0,1fr)_auto_52px] gap-x-3 sm:grid-cols-[minmax(0,1fr)_200px_110px_64px] sm:gap-x-5";

export function AddressTotalPanel({ holdings, tokens }: { holdings: AddressHoldings; tokens: TokenRow[] }) {
  const { isLoaded: isPriceLoaded, price } = usePricing();
  const now = useNow(1000);
  const akt = holdings.tokens.find(({ denom }) => denom === UAKT_DENOM);
  const isAktPriceMissing = !!akt && !isPriceLoaded;
  const totalUsd = isAktPriceMissing ? undefined : sumUsd(tokens);
  const hasUnpricedTokens = isPriceLoaded && tokens.some(({ usd }) => usd === undefined);

  return (
    <Panel label="Total value" className="flex flex-col gap-6 px-5 py-5 sm:px-6">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="flex flex-col gap-2.5">
          <Eyebrow className="text-[10px]">Total value</Eyebrow>
          <span className="text-[32px] font-semibold tabular-nums leading-none tracking-[-0.025em]">{formatUsdAmount(totalUsd)}</span>
          {hasUnpricedTokens && <span className="text-xs text-muted-foreground">Leaves out the tokens without a known price.</span>}
        </div>
        <span className="text-xs text-faint">
          At block <Link href={UrlService.block(holdings.height)}>{formatNumber(holdings.height)}</Link>, {formatAgo(Date.parse(holdings.time), now)}
        </span>
      </div>

      {akt && (
        <div className="flex flex-col gap-4">
          <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-muted" aria-hidden>
            {toHoldingShares(akt)
              .filter(({ share }) => share > 0)
              .map(({ part, share }) => (
                <div key={part} className={cn("h-full min-w-[3px]", PART_COLORS[part])} style={{ width: `${share * 100}%` }} />
              ))}
          </div>

          <div role="table" aria-label="AKT by where it is">
            {toHoldingShares(akt).map(({ part, label, amount, share }) => (
              <div key={part} role="row" className={cn(COLUMNS, "border-b border-muted py-2.5 text-xs", amount === "0" && "text-faint")}>
                <span role="rowheader" className="flex items-center gap-2.5">
                  <span aria-hidden className={cn("h-2.5 w-2.5 flex-none rounded-sm", amount === "0" ? "bg-muted" : PART_COLORS[part])} />
                  {label}
                </span>
                <span role="cell" className="text-right font-mono tabular-nums">
                  {formatCoin({ denom: UAKT_DENOM, amount })}
                </span>
                <span role="cell" className="text-right font-mono tabular-nums text-muted-foreground max-sm:hidden">
                  {formatUsdAmount(toUsd({ denom: UAKT_DENOM, amount }, isPriceLoaded ? price : undefined))}
                </span>
                <span role="cell" className="text-right font-mono tabular-nums text-muted-foreground">
                  {formatShare(share)}
                </span>
              </div>
            ))}
            <div role="row" className={cn(COLUMNS, "pt-3 text-xs font-semibold")}>
              <span role="rowheader">Total AKT</span>
              <span role="cell" className="text-right font-mono tabular-nums">
                {formatCoin({ denom: UAKT_DENOM, amount: akt.total })}
              </span>
              <span role="cell" className="text-right font-mono tabular-nums max-sm:hidden">
                {formatUsdAmount(toUsd({ denom: UAKT_DENOM, amount: akt.total }, isPriceLoaded ? price : undefined))}
              </span>
            </div>
          </div>
        </div>
      )}
    </Panel>
  );
}
