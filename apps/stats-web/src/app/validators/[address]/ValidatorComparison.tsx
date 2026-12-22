import { Eyebrow, Panel } from "@/components/stats/Panel";
import { formatCompact, formatNumber, formatShare } from "@/lib/statsFormat/statsFormat";
import { cn } from "@/lib/utils";
import { averageValidatorRows, toValidatorRows } from "@/lib/validatorRows/validatorRows";
import { useDashboardData, useExplorerValidators } from "@/queries";
import type { ValidatorDetail } from "@/services/explorer-api/explorer-api.service";

const UAKT_PER_AKT = 1_000_000;

/** The validator's figures beside the plain average of the active set, itself included. */
export function ValidatorComparison({ validator }: { validator: ValidatorDetail }) {
  const { data: validators } = useExplorerValidators();
  const { data: dashboard } = useDashboardData();
  const stakingApr = dashboard?.chainStats.stakingAPR;
  const [row] = toValidatorRows([validator], stakingApr);
  const activeRows =
    validators &&
    toValidatorRows(
      validators.filter(({ status }) => status === "bonded"),
      stakingApr
    );
  const average = activeRows && averageValidatorRows(activeRows);
  const rank = activeRows?.find(({ operatorAddress }) => operatorAddress === validator.operatorAddress)?.rank;

  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
      <Figure
        className="max-lg:col-span-2"
        label="Voting power"
        value={`${formatCompact(row.votingPowerUakt / UAKT_PER_AKT)} AKT`}
        note={
          row.isActive ? `${formatShare(row.votingPowerShare)}${rank ? ` · #${rank} of ${formatNumber(activeRows?.length)}` : ""}` : "Not in the active set"
        }
      />
      <Figure label="Commission" value={formatShare(row.commission)} note={averageNote(average?.commission)} />
      <Figure label="APR" value={formatShare(row.apr)} note={averageNote(average?.apr)} />
      <Figure label="Votes cast" value={`${formatNumber(row.votesCast)} of ${formatNumber(row.votesPossible)}`} note={averageNote(average?.voteShare)} />
      <Figure label="Uptime" value={formatShare(row.uptime)} note={averageNote(average?.uptime)} />
    </div>
  );
}

function averageNote(average: number | undefined) {
  return `Average ${formatShare(average)}`;
}

function Figure({ label, value, note, className }: { label: string; value: string; note: string; className?: string }) {
  return (
    <Panel label={label} className={cn("flex flex-col gap-2 px-5 py-4", className)}>
      <Eyebrow className="text-[10px]">{label}</Eyebrow>
      <span className="text-xl font-semibold tabular-nums leading-none tracking-[-0.02em]">{value}</span>
      <span className="font-mono text-[11px] leading-none text-faint">{note}</span>
    </Panel>
  );
}
