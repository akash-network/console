"use client";
import { useMemo, useState } from "react";

import { Link } from "@/components/Link/Link";
import { LoadError, Panel, StatCard } from "@/components/stats/Panel";
import { EMPTY_VALUE, formatCompact, formatNumber } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { cn } from "@/lib/utils";
import type { ValidatorRow, ValidatorSort, ValidatorSortKey } from "@/lib/validatorRows/validatorRows";
import { countValidatorsToHalt, searchValidatorRows, sortValidatorRows, toValidatorRows } from "@/lib/validatorRows/validatorRows";
import { useDashboardData, useExplorerValidators } from "@/queries";

const UAKT_PER_AKT = 1_000_000;
const COLUMNS_CLASS = "grid grid-cols-[28px_minmax(0,1fr)_88px_72px] gap-3 lg:grid-cols-[36px_minmax(0,1fr)_150px_90px_100px_76px_120px_76px_80px] lg:gap-4";
const COLUMNS: Array<{ key: ValidatorSortKey; title: string; isWideOnly?: boolean }> = [
  { key: "rank", title: "#" },
  { key: "moniker", title: "Validator" },
  { key: "votingPowerUakt", title: "Voting power" },
  { key: "cumulativeShare", title: "Cumulative", isWideOnly: true },
  { key: "commission", title: "Commission" },
  { key: "apr", title: "APR", isWideOnly: true },
  { key: "voteShare", title: "Votes cast", isWideOnly: true },
  { key: "missedBlocks", title: "Missed", isWideOnly: true },
  { key: "uptime", title: "Uptime", isWideOnly: true }
];
const ASCENDING_FIRST = new Set<ValidatorSortKey>(["rank", "moniker", "commission"]);

export function ExplorerValidators() {
  const { data: validators, isError, refetch } = useExplorerValidators();
  const { data: dashboard } = useDashboardData();
  const [isActiveShown, setIsActiveShown] = useState(true);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<ValidatorSort>({ key: "rank", isDescending: false });
  const stakingApr = dashboard?.chainStats.stakingAPR;
  const rows = useMemo(() => validators && toRowsByStatus(validators, stakingApr), [validators, stakingApr]);
  const shownRows = rows && sortValidatorRows(searchValidatorRows(isActiveShown ? rows.active : rows.inactive, search), sort);
  const uptimeWindow = validators?.[0]?.uptime.window;

  function sortBy(key: ValidatorSortKey) {
    setSort({ key, isDescending: sort.key === key ? !sort.isDescending : !ASCENDING_FIRST.has(key) });
  }

  return (
    <div className="flex flex-col gap-4 pt-7">
      <h1 className="text-2xl font-semibold leading-tight tracking-[-0.025em]">Validators</h1>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Active validators" value={formatNumber(rows?.active.length)} />
        <StatCard label="Bonded" value={rows ? `${formatCompact(sumOf(rows.active) / UAKT_PER_AKT)} AKT` : EMPTY_VALUE} />
        <StatCard label="Staking APR" value={formatShare(stakingApr)} />
        <StatCard label="Enough to halt the chain" value={rows ? formatNumber(countValidatorsToHalt(rows.active)) : EMPTY_VALUE} />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Validator status" className="flex rounded-md border p-0.5">
          {[true, false].map(isActive => (
            <button
              key={String(isActive)}
              type="button"
              aria-pressed={isActiveShown === isActive}
              onClick={() => setIsActiveShown(isActive)}
              className={cn(
                "rounded px-3 py-1.5 text-xs font-medium",
                isActiveShown === isActive ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground"
              )}
            >
              {isActive ? "Active" : "Inactive"}{" "}
              <span className="font-mono text-[11px] text-faint">{formatNumber((isActive ? rows?.active : rows?.inactive)?.length)}</span>
            </button>
          ))}
        </div>
        <input
          type="search"
          value={search}
          onChange={event => setSearch(event.target.value)}
          aria-label="Search validators"
          placeholder="Search validators"
          className="h-8 w-full rounded-md border bg-card px-3 text-xs outline-none placeholder:text-faint focus:border-akash focus:ring-[3px] focus:ring-akash/20 sm:w-56"
        />
      </div>

      <Panel className="px-4 pb-4 pt-2 sm:px-6">
        <div role="table" aria-label="Validators">
          <div role="row" className={cn(COLUMNS_CLASS, "border-b pb-2.5 pt-3.5")}>
            {COLUMNS.map(({ key, title, isWideOnly }) => (
              <span
                key={key}
                role="columnheader"
                aria-sort={sort.key !== key ? undefined : sort.isDescending ? "descending" : "ascending"}
                className={cn("flex", isWideOnly && "max-lg:hidden", isNumeric(key) && "justify-end")}
              >
                <button
                  type="button"
                  onClick={() => sortBy(key)}
                  className={cn(
                    "font-mono text-[10px] font-medium uppercase leading-none tracking-[0.1em] hover:text-foreground",
                    sort.key === key ? "text-foreground" : "text-faint"
                  )}
                >
                  {title}
                  {sort.key === key && <span aria-hidden>{sort.isDescending ? " ↓" : " ↑"}</span>}
                </button>
              </span>
            ))}
          </div>

          {!shownRows && isError && <LoadError subject="validators" onRetry={() => refetch()} />}
          {!shownRows && !isError && Array.from({ length: 12 }, (_, index) => <div key={index} className="my-2 h-7 animate-pulse rounded bg-nested" />)}
          {shownRows?.length === 0 && (
            <p className="py-10 text-center text-sm text-muted-foreground">
              {search.trim() ? "No validator matches this search." : `There are no ${isActiveShown ? "active" : "inactive"} validators.`}
            </p>
          )}
          {shownRows?.map(row => <ValidatorTableRow key={row.operatorAddress} row={row} />)}
        </div>
      </Panel>

      <p className="max-w-3xl text-xs leading-relaxed text-muted-foreground">
        APR is what staking pays in a year after the validator&apos;s commission. It comes from inflation less the community tax, shared over all bonded AKT,
        and leaves out transaction fees. Votes cast counts the proposals decided since the validator was created.
        {uptimeWindow && ` Missed blocks and uptime cover the last ${formatNumber(uptimeWindow)} blocks.`}
      </p>
    </div>
  );
}

function ValidatorTableRow({ row }: { row: ValidatorRow }) {
  return (
    <div role="row" className={cn(COLUMNS_CLASS, "items-center border-b border-muted py-2.5 text-xs leading-tight")}>
      <span role="cell" className="font-mono text-faint">
        {row.rank}
      </span>
      <span role="cell" className="flex min-w-0 items-center gap-2 text-[13px] font-medium">
        <Link href={UrlService.validator(row.operatorAddress)} className="truncate text-foreground hover:text-akash hover:no-underline">
          {row.moniker}
        </Link>
        {row.isJailed && <span className="flex-none rounded border border-akash/40 px-1.5 py-0.5 text-[10px] font-medium leading-none text-akash">Jailed</span>}
      </span>
      <span role="cell" className="text-right font-mono tabular-nums">
        {formatCompact(row.votingPowerUakt / UAKT_PER_AKT)}
        {row.isActive && <span className="text-faint max-lg:block max-lg:text-[11px] lg:ml-2">{formatShare(row.votingPowerShare)}</span>}
      </span>
      <span role="cell" className="text-right font-mono tabular-nums text-muted-foreground max-lg:hidden">
        {row.isActive ? formatShare(row.cumulativeShare) : EMPTY_VALUE}
      </span>
      <span role="cell" className="text-right font-mono tabular-nums">
        {formatShare(row.commission)}
      </span>
      <span role="cell" className="text-right font-mono tabular-nums max-lg:hidden">
        {formatShare(row.apr)}
      </span>
      <span role="cell" className="text-right font-mono tabular-nums max-lg:hidden">
        {row.votesPossible === 0 ? (
          EMPTY_VALUE
        ) : (
          <>
            {row.votesCast} <span className="text-faint">/ {row.votesPossible}</span>
          </>
        )}
      </span>
      <span role="cell" className="text-right font-mono tabular-nums max-lg:hidden">
        {row.uptime === undefined ? EMPTY_VALUE : formatNumber(row.missedBlocks)}
      </span>
      <span role="cell" className="text-right font-mono tabular-nums max-lg:hidden">
        {formatShare(row.uptime)}
      </span>
    </div>
  );
}

function toRowsByStatus(validators: Parameters<typeof toValidatorRows>[0], stakingApr: number | undefined) {
  return {
    active: toValidatorRows(
      validators.filter(({ status }) => status === "bonded"),
      stakingApr
    ),
    inactive: toValidatorRows(
      validators.filter(({ status }) => status !== "bonded"),
      stakingApr
    )
  };
}

function sumOf(rows: ValidatorRow[]) {
  return rows.reduce((sum, { votingPowerUakt }) => sum + votingPowerUakt, 0);
}

function isNumeric(key: ValidatorSortKey) {
  return key !== "rank" && key !== "moniker";
}

function formatShare(share: number | undefined) {
  return share === undefined ? EMPTY_VALUE : `${(share * 100).toFixed(2)}%`;
}
