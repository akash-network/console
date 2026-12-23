import { formatCoin } from "@/lib/coins/coins";
import { toMonthlyCoin } from "@/lib/leaseTotals/leaseTotals";
import { EMPTY_VALUE, formatNumber } from "@/lib/statsFormat/statsFormat";
import { cn } from "@/lib/utils";
import { useTokenUnits } from "@/queries";
import type { LeaseTotal } from "@/services/explorer-api/explorer-api.service";

const COLUMNS = "grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 md:grid-cols-[minmax(0,1fr)_170px_90px_90px_170px] md:gap-x-5";
const HARDWARE_LABELS = { gpu: "GPU", cpu: "CPU only" };

export function LeaseTotalsTable({ label, amountLabel, totals }: { label: string; amountLabel: string; totals: LeaseTotal[] }) {
  const units = useTokenUnits();

  return (
    <div role="table" aria-label={label}>
      <div
        role="row"
        className={cn(COLUMNS, "border-b pb-2.5 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.1em] text-faint max-md:hidden")}
      >
        <span role="columnheader">Hardware</span>
        <span role="columnheader" className="text-right">
          {amountLabel}
        </span>
        <span role="columnheader" className="text-right">
          Leases
        </span>
        <span role="columnheader" className="text-right">
          Active
        </span>
        <span role="columnheader" className="text-right">
          Per month now
        </span>
      </div>
      {totals.map(total => {
        const monthly = toMonthlyCoin(total);

        return (
          <div key={`${total.hardware}-${total.denom}`} role="row" className={cn(COLUMNS, "border-b border-muted py-2.5 text-xs")}>
            <span role="cell" className="font-medium">
              {HARDWARE_LABELS[total.hardware]}
            </span>
            <span role="cell" className="text-right font-mono tabular-nums">
              {formatCoin({ denom: total.denom, amount: total.amount }, units)}
            </span>
            <span role="cell" className="font-mono tabular-nums text-muted-foreground md:text-right">
              {formatNumber(total.leases)}
              <span className="font-sans md:hidden"> leases</span>
            </span>
            <span role="cell" className="text-right font-mono tabular-nums text-muted-foreground">
              {formatNumber(total.activeLeases)}
              <span className="font-sans md:hidden"> active</span>
            </span>
            <span role="cell" className={cn("text-right font-mono tabular-nums text-muted-foreground max-md:col-span-2", !monthly && "max-md:hidden")}>
              {monthly ? formatCoin(monthly, units) : EMPTY_VALUE}
              <span className="font-sans md:hidden"> per month now</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}
