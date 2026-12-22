"use client";
import { Link } from "@/components/Link/Link";
import { LoadError, Panel, PanelTitle } from "@/components/stats/Panel";
import { ShowMoreButton } from "@/components/stats/ShowMoreButton";
import { EMPTY_VALUE, formatAddress, formatAkt, formatShare } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { cn } from "@/lib/utils";
import { useValidatorDelegators } from "@/queries";
import type { ValidatorDetail } from "@/services/explorer-api/explorer-api.service";

const COLUMNS = "grid grid-cols-[28px_minmax(0,1fr)_96px] gap-x-3 sm:grid-cols-[36px_minmax(0,1fr)_140px_90px] sm:gap-x-5";

export function ValidatorDelegatorsPanel({ validator: { operatorAddress, accountAddress } }: { validator: ValidatorDetail }) {
  const { data, isError, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } = useValidatorDelegators(operatorAddress);
  const delegators = data?.pages.flatMap(page => page.delegators);

  return (
    <Panel label="Delegators" className="flex flex-col gap-3 px-5 py-5 sm:px-6">
      <PanelTitle>Delegators</PanelTitle>

      {!delegators && isError && <LoadError subject="delegators" onRetry={() => refetch()} />}
      {!delegators && !isError && <div aria-busy aria-label="Loading delegators" className="h-60 animate-pulse rounded bg-nested" />}
      {delegators?.length === 0 && <p className="text-sm text-muted-foreground">Nobody delegates to this validator.</p>}

      {delegators && delegators.length > 0 && (
        <div role="table" aria-label="Delegators">
          <div role="row" className={cn(COLUMNS, "border-b pb-2.5 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.1em] text-faint")}>
            <span role="columnheader">#</span>
            <span role="columnheader">Account</span>
            <span role="columnheader" className="text-right">
              Stake
            </span>
            <span role="columnheader" className="text-right max-sm:hidden">
              Share
            </span>
          </div>
          {delegators.map(({ address, amount, share }, index) => (
            <div key={address} role="row" className={cn(COLUMNS, "border-b border-muted py-2.5 font-mono text-xs")}>
              <span role="cell" className="text-faint">
                {index + 1}
              </span>
              <span role="cell" className="truncate">
                <Link href={UrlService.address(address)} title={address}>
                  {formatAddress(address)}
                </Link>
                {address === accountAddress && <span className="ml-2 font-sans text-[11px] text-muted-foreground">the validator itself</span>}
              </span>
              <span role="cell" className="text-right tabular-nums">
                {amount === null ? EMPTY_VALUE : formatAkt(amount)}
              </span>
              <span role="cell" className="text-right tabular-nums text-muted-foreground max-sm:hidden">
                {formatShare(share ?? undefined)}
              </span>
            </div>
          ))}
        </div>
      )}

      {hasNextPage && <ShowMoreButton subject="delegators" isLoading={isFetchingNextPage} onClick={() => fetchNextPage()} />}
    </Panel>
  );
}
