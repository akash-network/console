"use client";
import { useState } from "react";

import { Link } from "@/components/Link/Link";
import { Panel, PanelTitle } from "@/components/stats/Panel";
import { ShowMoreButton } from "@/components/stats/ShowMoreButton";
import { UAKT_DENOM } from "@/config/denom.config";
import { formatCoin, formatCoins } from "@/lib/coins/coins";
import { UrlService } from "@/lib/urlUtils";
import { cn } from "@/lib/utils";
import { useTokenUnits } from "@/queries";
import type { AddressHoldings } from "@/services/explorer-api/explorer-api.service";

const ROWS_PER_PAGE = 10;
const COLUMNS = "grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,1fr)_170px_170px] sm:gap-x-5";

export function AddressStakePanel({ stakes }: { stakes: AddressHoldings["delegations"] }) {
  const units = useTokenUnits();
  const [shownCount, setShownCount] = useState(ROWS_PER_PAGE);

  return (
    <Panel label="Staked with" className="flex flex-col gap-3 px-5 py-5 sm:px-6">
      <PanelTitle>Staked with</PanelTitle>

      {stakes.length === 0 && <p className="text-sm text-muted-foreground">This address stakes with no validator.</p>}
      {stakes.length > 0 && (
        <div role="table" aria-label="Staked with">
          <div
            role="row"
            className={cn(COLUMNS, "border-b pb-2.5 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.1em] text-faint max-sm:hidden")}
          >
            <span role="columnheader">Validator</span>
            <span role="columnheader" className="text-right">
              Stake
            </span>
            <span role="columnheader" className="text-right">
              Unclaimed rewards
            </span>
          </div>
          {stakes.slice(0, shownCount).map(({ validator, amount, rewards }) => (
            <div key={validator.operatorAddress} role="row" className={cn(COLUMNS, "border-b border-muted py-2.5 text-xs")}>
              <span role="cell" className="flex min-w-0 items-baseline gap-2">
                <Link
                  href={UrlService.validator(validator.operatorAddress)}
                  className="truncate font-medium text-foreground hover:text-akash hover:no-underline"
                >
                  {validator.moniker ?? validator.operatorAddress}
                </Link>
                {validator.status !== null && validator.status !== "bonded" && (
                  <span className="flex-none text-[11px] text-muted-foreground">{validator.jailed ? "Jailed" : "Inactive"}, earns nothing</span>
                )}
              </span>
              <span role="cell" className="text-right font-mono tabular-nums">
                {formatCoin({ denom: UAKT_DENOM, amount })}
              </span>
              <span role="cell" className="text-right font-mono tabular-nums text-muted-foreground max-sm:col-span-2">
                <span className="font-sans sm:hidden">Rewards </span>
                {formatCoins(rewards, units) || "None"}
              </span>
            </div>
          ))}
        </div>
      )}

      {stakes.length > shownCount && <ShowMoreButton subject="validators" onClick={() => setShownCount(count => count + ROWS_PER_PAGE)} />}
    </Panel>
  );
}
