import { LiveTallyNote } from "./LiveTallyNote";

import { Panel, PanelTitle } from "@/components/stats/Panel";
import type { TallyCheck } from "@/lib/proposalResult/proposalResult";
import { toTallyChecks, toVoteShares, VOTE_OPTION_LABELS } from "@/lib/proposalResult/proposalResult";
import { formatCompact, formatNumber } from "@/lib/statsFormat/statsFormat";
import { cn } from "@/lib/utils";
import type { ProposalDetail } from "@/services/explorer-api/explorer-api.service";

const OPTION_COLORS = { yes: "bg-emerald-500", no: "bg-akash", noWithVeto: "bg-amber-500", abstain: "bg-faint" };
const UAKT_PER_AKT = 1_000_000;

export function ProposalResultPanel({ proposal }: { proposal: ProposalDetail }) {
  const { finalTally, liveTally } = proposal;
  const tally = finalTally ?? liveTally;
  const checks = tally && toTallyChecks(tally, proposal);

  return (
    <Panel label="Result" className="flex flex-col gap-5 px-5 py-5 sm:px-6">
      <div className="flex items-baseline justify-between gap-3">
        <PanelTitle>{liveTally ? "Result so far" : "Result"}</PanelTitle>
        {proposal.votes.total > 0 && <span className="font-mono text-[11px] text-faint">{formatNumber(proposal.votes.total)} accounts voted</span>}
      </div>

      {tally ? <VoteShares tally={tally} /> : <p className="text-sm text-muted-foreground">{withoutTallyText(proposal)}</p>}

      {checks && (
        <div className="grid gap-5 border-t border-muted pt-5 sm:grid-cols-3">
          {checks.turnout ? (
            <CheckMeter label="Turnout" check={checks.turnout} limitLabel="quorum" outcomes={["Quorum reached", "Quorum not reached"]} />
          ) : (
            <p className="text-xs leading-relaxed text-muted-foreground">Turnout is not known, because this vote is older than the record of bonded AKT.</p>
          )}
          <CheckMeter label="Yes, without abstain" check={checks.yes} limitLabel="needed" outcomes={["Enough yes votes", "Not enough yes votes"]} />
          <CheckMeter label="No with veto" check={checks.veto} limitLabel="limit" outcomes={["Not vetoed", "Vetoed"]} />
        </div>
      )}

      {liveTally && <LiveTallyNote liveTally={liveTally} votingEndTime={proposal.votingEndTime} missingUakt={checks?.turnout?.missingUakt ?? 0} />}

      {proposal.failedReason && <p className="break-words text-sm text-muted-foreground">The chain could not execute it: {proposal.failedReason}</p>}
    </Panel>
  );
}

function VoteShares({ tally }: { tally: NonNullable<ProposalDetail["finalTally"]> }) {
  const shares = toVoteShares(tally);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-muted" aria-hidden>
        {shares.map(({ option, percent }) => (
          <div key={option} className={OPTION_COLORS[option]} style={{ width: `${percent}%` }} />
        ))}
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-4">
        {shares.map(({ option, uakt, percent }) => (
          <div key={option} className="flex flex-col gap-1">
            <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className={cn("h-2 w-2 flex-none rounded-[2px]", OPTION_COLORS[option])} aria-hidden />
              {VOTE_OPTION_LABELS[option]}
            </dt>
            <dd className="text-lg font-semibold tabular-nums leading-tight tracking-[-0.02em]">
              {percent.toFixed(2)}%
              <span className="block font-mono text-[11px] font-normal tracking-normal text-faint">{formatCompact(uakt / UAKT_PER_AKT)} AKT</span>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function CheckMeter({ label, check, limitLabel, outcomes }: { label: string; check: TallyCheck; limitLabel: string; outcomes: [met: string, unmet: string] }) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-mono font-medium tabular-nums">{check.percent.toFixed(2)}%</span>
      </div>
      <div className="relative h-1.5 rounded-full bg-muted" aria-hidden>
        <div className="h-full rounded-full bg-muted-foreground" style={{ width: `${Math.min(100, check.percent)}%` }} />
        <div className="absolute -inset-y-1 w-0.5 bg-foreground" style={{ left: `${check.limitPercent}%` }} />
      </div>
      <span className="text-[11px] text-faint">
        {check.isMet ? outcomes[0] : outcomes[1]} · {check.limitPercent.toFixed(1)}% {limitLabel}
      </span>
    </div>
  );
}

function withoutTallyText({ status }: ProposalDetail) {
  switch (status) {
    case "voting_period":
      return "Voting is open. Its running tally appears here within a few minutes.";
    case "deposit_period":
      return "Voting starts once the deposit reaches the minimum.";
    case "deposit_not_met":
      return "This proposal never went to a vote, because its deposit did not reach the minimum in time.";
    default:
      return "The result of this vote is not recorded yet.";
  }
}
