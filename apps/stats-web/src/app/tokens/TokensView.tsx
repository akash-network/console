"use client";
import { useMemo, useState } from "react";

import { LoadError, Panel, StatCard } from "@/components/stats/Panel";
import { SegmentedTabs } from "@/components/stats/Toggles";
import { TokenLink } from "@/components/TokenLink";
import type { TokenUnits } from "@/lib/coins/coins";
import { formatCompactAmount } from "@/lib/coins/coins";
import { formatDateTime, formatNumber, formatTokenPrice, formatUsd, formatUsdAmount } from "@/lib/statsFormat/statsFormat";
import type { TokenListRow } from "@/lib/tokenRows/tokenRows";
import { searchTokenRows, sumArrivedValue, toTokenListRows } from "@/lib/tokenRows/tokenRows";
import { cn } from "@/lib/utils";
import { useTokens } from "@/queries";

const COLUMNS = "grid grid-cols-[minmax(0,1fr)_84px_84px] gap-x-3 md:grid-cols-[minmax(0,1fr)_110px_120px_120px_100px] md:gap-x-5";

type TokenGroup = "named" | "unnamed";

export function TokensView() {
  const { data, isError, refetch } = useTokens();

  return (
    <div className="flex flex-col gap-4 pt-7">
      <h1 className="text-2xl font-semibold leading-tight tracking-[-0.025em]">Tokens</h1>

      {data === undefined && isError && (
        <Panel>
          <LoadError subject="the tokens" onRetry={() => refetch()} />
        </Panel>
      )}
      {data === undefined && !isError && <div aria-busy aria-label="Loading the tokens" className="h-96 animate-pulse rounded-lg bg-nested" />}
      {data === null && (
        <Panel className="px-6 py-10 text-center text-sm text-muted-foreground">The tokens have not been counted yet. Come back in a few minutes.</Panel>
      )}
      {data && <LoadedTokens tokens={data} />}
    </div>
  );
}

function LoadedTokens({ tokens: { tokens, units, height, time } }: { tokens: NonNullable<ReturnType<typeof useTokens>["data"]> }) {
  const [group, setGroup] = useState<TokenGroup>("named");
  const [search, setSearch] = useState("");
  const rows = useMemo(() => toTokenListRows(tokens), [tokens]);
  const named = rows.filter(({ token }) => token.symbol !== null);
  const unnamed = rows.filter(({ token }) => token.symbol === null);
  const shownRows = searchTokenRows(group === "named" ? named : unnamed, search);
  const goneCount = tokens.length - rows.length;

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Tokens on Akash" value={formatNumber(rows.length)} />
        <StatCard label="With a known name" value={formatNumber(named.length)} />
        <StatCard label="Value from other chains" value={formatUsd(sumArrivedValue(rows), { compact: true })} />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs<TokenGroup>
          label="Group of tokens"
          options={[
            { value: "named", label: `Named ${formatNumber(named.length)}` },
            { value: "unnamed", label: `Unnamed ${formatNumber(unnamed.length)}` }
          ]}
          value={group}
          onChange={setGroup}
        />
        <input
          type="search"
          value={search}
          onChange={event => setSearch(event.target.value)}
          aria-label="Search tokens"
          placeholder="Search by name, chain or denom"
          className="h-8 w-full rounded-md border bg-card px-3 text-xs outline-none placeholder:text-faint focus:border-akash focus:ring-[3px] focus:ring-akash/20 sm:w-64"
        />
      </div>

      <Panel label="Tokens" className="px-4 pb-4 pt-2 sm:px-6">
        <div role="table" aria-label="Tokens">
          <div
            role="row"
            className={cn(COLUMNS, "border-b pb-2.5 pt-3.5 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.1em] text-faint")}
          >
            <span role="columnheader">Token</span>
            <span role="columnheader" className="text-right max-md:hidden">
              Price
            </span>
            <span role="columnheader" className="text-right">
              Supply
            </span>
            <span role="columnheader" className="text-right">
              Value
            </span>
            <span role="columnheader" className="text-right max-md:hidden">
              Holders
            </span>
          </div>
          {shownRows.length === 0 && <p className="py-10 text-center text-sm text-muted-foreground">No token matches this search.</p>}
          {shownRows.map(row => (
            <TokenTableRow key={row.token.denom} row={row} units={units} />
          ))}
        </div>
      </Panel>

      <p className="max-w-3xl text-xs leading-relaxed text-muted-foreground">
        A token goes by a name only when the public Cosmos chain registry lists the exact way it came to Akash, because anyone can give a token of their own a
        known name. The same token that came another way is listed apart. Amounts of unnamed tokens are in their smallest unit. The value from other chains
        leaves out tokens without a known price.
        {goneCount > 0 && ` ${formatNumber(goneCount)} more tokens came to Akash and have all left again.`} As of block {formatNumber(height)},{" "}
        {formatDateTime(Date.parse(time))}.
      </p>
    </>
  );
}

function TokenTableRow({ row: { token, valueUsd }, units }: { row: TokenListRow; units: TokenUnits }) {
  const { denom, symbol, name, path, supply, priceUsd, holders } = token;

  return (
    <div role="row" className={cn(COLUMNS, "items-center border-b border-muted py-2.5 font-mono text-xs tabular-nums")}>
      <span role="cell" className="flex min-w-0 flex-col gap-1 font-sans">
        <TokenLink denom={denom} />
        <span className={cn("truncate text-[11px] text-faint", !symbol && "font-mono")} title={path ?? undefined}>
          {symbol ? name : path}
        </span>
      </span>
      <span role="cell" className="text-right text-muted-foreground max-md:hidden">
        {formatTokenPrice(priceUsd ?? undefined)}
      </span>
      <span role="cell" className="text-right">
        {formatCompactAmount({ denom, amount: supply }, units)}
      </span>
      <span role="cell" className="text-right">
        {valueUsd !== undefined && valueUsd >= 10_000 ? formatUsd(valueUsd, { compact: true }) : formatUsdAmount(valueUsd)}
      </span>
      <span role="cell" className="text-right text-muted-foreground max-md:hidden">
        {formatNumber(holders ?? undefined)}
      </span>
    </div>
  );
}
