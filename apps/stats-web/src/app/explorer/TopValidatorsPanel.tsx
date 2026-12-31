"use client";
import { Link } from "@/components/Link/Link";
import { LoadError, Panel, PanelTitle } from "@/components/stats/Panel";
import { formatCompact, formatPercent } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { useValidators } from "@/queries";

const VALIDATOR_LIMIT = 5;
const UAKT_PER_AKT = 1_000_000;

export function TopValidatorsPanel() {
  const { data: validators, isError, refetch } = useValidators();

  return (
    <Panel className="flex flex-col px-5 py-5 sm:px-6">
      <div className="flex items-baseline justify-between gap-3 pb-2.5">
        <PanelTitle>Top validators</PanelTitle>
        <Link href={UrlService.validators()} className="text-xs font-medium text-muted-foreground hover:text-akash hover:no-underline">
          All validators →
        </Link>
      </div>
      {!validators && isError && <LoadError subject="validators" onRetry={() => refetch()} />}
      {!validators &&
        !isError &&
        Array.from({ length: VALIDATOR_LIMIT }, (_, index) => <div key={index} className="my-1.5 h-5 animate-pulse rounded bg-nested" />)}
      {validators && (
        <ul>
          {validators.slice(0, VALIDATOR_LIMIT).map(validator => (
            <li
              key={validator.operatorAddress}
              className="grid grid-cols-[24px_minmax(0,1fr)_96px_56px] items-center gap-2.5 border-b border-muted py-2 text-xs"
            >
              <span className="font-mono text-faint">{validator.rank}</span>
              <Link href={UrlService.validator(validator.operatorAddress)} className="truncate text-foreground hover:text-akash hover:no-underline">
                {validator.moniker}
              </Link>
              <span className="text-right font-mono">{formatCompact(validator.votingPower / UAKT_PER_AKT)} AKT</span>
              <span className="text-right font-mono text-[11px] text-faint">{formatPercent(validator.votingPowerRatio * 100)}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
