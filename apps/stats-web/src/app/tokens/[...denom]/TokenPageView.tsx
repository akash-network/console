"use client";
import type { ReactNode } from "react";

import { TokenHoldersPanel } from "./TokenHoldersPanel";

import { Link } from "@/components/Link/Link";
import { LoadError, Panel, PanelTitle, StatCard } from "@/components/stats/Panel";
import { UAKT_DENOM } from "@/config/denom.config";
import type { TokenUnits } from "@/lib/coins/coins";
import { formatCoin, formatCompactAmount, tokenLabel } from "@/lib/coins/coins";
import { formatDateTime, formatNumber, formatTokenPrice, formatUsdAmount } from "@/lib/statsFormat/statsFormat";
import { isReturnedAkt, toJourney, toSupplyValue } from "@/lib/tokenRows/tokenRows";
import { UrlService } from "@/lib/urlUtils";
import { useTokens } from "@/queries";
import type { Token } from "@/services/explorer-api/explorer-api.service";

export function TokenPageView({ denom }: { denom: string }) {
  const { data, isError, refetch } = useTokens();
  const token = data?.tokens.find(token => token.denom === denom);

  return (
    <div className="flex flex-col gap-4 pt-7">
      <TokenHeader denom={denom} token={token} />

      {data === undefined && isError && (
        <Panel>
          <LoadError subject="this token" onRetry={() => refetch()} />
        </Panel>
      )}
      {data === undefined && !isError && <div aria-busy aria-label="Loading the token" className="h-96 animate-pulse rounded-lg bg-nested" />}
      {data !== undefined && !token && (
        <Panel className="px-6 py-10 text-center text-sm text-muted-foreground">
          {data ? "There is no such token on Akash." : "The tokens have not been counted yet. Come back in a few minutes."}
        </Panel>
      )}

      {data && token && (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatCard label="Price" value={formatTokenPrice(token.priceUsd ?? undefined)} />
            <StatCard label="Supply on Akash" value={formatCompactAmount({ denom, amount: token.supply }, data.units)} />
            <StatCard label="Value of the supply" value={formatUsdAmount(toSupplyValue(token))} />
            <StatCard label="Holders" value={formatNumber(token.holders ?? undefined)} />
          </div>
          <TokenFactsPanel token={token} units={data.units} />
          {denom === UAKT_DENOM ? <AktHoldersPanel /> : <TokenHoldersPanel token={token} units={data.units} />}
          <p className="text-xs text-muted-foreground">
            As of block {formatNumber(data.height)}, {formatDateTime(Date.parse(data.time))}.
          </p>
        </>
      )}
    </div>
  );
}

function TokenHeader({ denom, token }: { denom: string; token: Token | undefined }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Link href={UrlService.tokens()} className="w-fit text-xs text-muted-foreground">
        Tokens
      </Link>
      <h1 className="flex flex-wrap items-baseline gap-x-3 text-2xl font-semibold leading-tight tracking-[-0.025em]">
        {token?.symbol ?? tokenLabel(denom)}
        {token?.name && (
          <span className="text-base font-normal tracking-normal text-muted-foreground">
            {token.name}
            {token.route.length > 1 && `, via ${token.route[0]}`}
          </span>
        )}
      </h1>
    </div>
  );
}

function TokenFactsPanel({ token, units }: { token: Token; units: TokenUnits }) {
  const { denom, symbol, path, supply, communityPool } = token;

  return (
    <Panel label="Details" className="flex flex-col gap-4 px-5 py-5 sm:px-6">
      <PanelTitle>Details</PanelTitle>
      {!symbol && (
        <p className="max-w-3xl text-[13px] text-muted-foreground">
          The public Cosmos chain registry does not list the way this token came to Akash, so there is no telling what it is. Anyone can give a token of their
          own the name of a known one.
        </p>
      )}
      {isReturnedAkt(token) && (
        <p className="max-w-3xl text-[13px] text-muted-foreground">
          This is AKT that left Akash and came back another way. It can&apos;t pay fees or be staked until it goes back the way it came.
        </p>
      )}
      <dl className="flex flex-col gap-3 text-[13px]">
        {symbol && <Fact label="Route to Akash">{token.route.length > 0 ? toJourney(token).join(" → ") : "Made on Akash"}</Fact>}
        <Fact label="Exact supply">{formatCoin({ denom, amount: supply }, units)}</Fact>
        <Fact label="In the community pool">{communityPool === "0" ? "None" : formatCoin({ denom, amount: communityPool }, units)}</Fact>
        <Fact label="Denom">{denom}</Fact>
        {path && path !== denom && <Fact label="Path">{path}</Fact>}
      </dl>
    </Panel>
  );
}

function AktHoldersPanel() {
  return (
    <Panel label="Largest holders" className="flex flex-col gap-3 px-5 py-5 sm:px-6">
      <PanelTitle>Largest holders</PanelTitle>
      <p className="text-[13px] text-muted-foreground">
        AKT can be staked as well as held, so its holders have <Link href={UrlService.accounts()}>their own page</Link>.
      </p>
    </Panel>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 sm:grid-cols-[170px_minmax(0,1fr)] sm:gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-all font-mono text-xs leading-relaxed">{children}</dd>
    </div>
  );
}
