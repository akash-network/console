import { MeterBar, Panel, PanelTitle } from "@/components/stats/Panel";
import { toGroupLabels } from "@/lib/accountGroups/accountGroups";
import { EMPTY_VALUE, formatAkt, formatNumber, formatShare } from "@/lib/statsFormat/statsFormat";
import { cn } from "@/lib/utils";
import type { AccountDistribution } from "@/services/explorer-api/explorer-api.service";

const COLUMNS = "grid grid-cols-[minmax(0,1fr)_72px_64px] gap-x-3 sm:grid-cols-[150px_90px_120px_minmax(0,1fr)_64px] sm:gap-x-5";

export function AccountGroupsPanel({ groups }: { groups: AccountDistribution["groups"] }) {
  const labels = toGroupLabels(groups.map(({ minimum }) => minimum));
  const largestFirst = groups.map((group, index) => ({ ...group, label: labels[index] })).reverse();

  return (
    <Panel label="Accounts by size" className="flex flex-col gap-3 px-5 py-5 sm:px-6">
      <PanelTitle>Accounts by size</PanelTitle>
      <div role="table" aria-label="Accounts by size">
        <div role="row" className={cn(COLUMNS, "border-b pb-2.5 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.1em] text-faint")}>
          <span role="columnheader">Each holds</span>
          <span role="columnheader" className="text-right">
            Accounts
          </span>
          <span role="columnheader" className="text-right max-sm:hidden">
            Together
          </span>
          <span role="columnheader" className="text-right sm:col-span-2">
            Share
          </span>
        </div>
        {largestFirst.map(({ label, accounts, amount, share }) => (
          <div key={label} role="row" className={cn(COLUMNS, "items-center border-b border-muted py-2.5 font-mono text-xs tabular-nums")}>
            <span role="cell" className="font-sans">
              {label}
            </span>
            <span role="cell" className="text-right">
              {formatNumber(accounts)}
            </span>
            <span role="cell" className="text-right max-sm:hidden">
              {formatAkt(amount)}
            </span>
            <MeterBar percent={(share ?? 0) * 100} className="max-sm:hidden" />
            <span role="cell" className="text-right text-muted-foreground">
              {share === null ? EMPTY_VALUE : formatShare(share)}
            </span>
          </div>
        ))}
      </div>
    </Panel>
  );
}
