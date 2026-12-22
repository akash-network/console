import type { ReactNode } from "react";

import { Link } from "@/components/Link/Link";
import { Panel, PanelTitle } from "@/components/stats/Panel";
import { formatCoins } from "@/lib/coins/coins";
import { formatAddress, formatDateTime } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { useProposalDeposits } from "@/queries";
import type { ProposalDetail } from "@/services/explorer-api/explorer-api.service";

export function ProposalFactsPanel({ proposal }: { proposal: ProposalDetail }) {
  const { data } = useProposalDeposits({ id: proposal.id, isOpen: proposal.status === "deposit_period" });

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Panel label="Details" className="flex flex-col gap-3.5 px-5 py-5">
        <PanelTitle>Details</PanelTitle>
        <dl className="flex flex-col gap-3 text-xs">
          <Fact label="Proposer">{proposal.proposer ? <ShortAddressLink address={proposal.proposer} /> : "Not recorded"}</Fact>
          <DateFact label="Submitted" time={proposal.submitTime} />
          {proposal.votingStartTime ? (
            <>
              <DateFact label="Voting started" time={proposal.votingStartTime} />
              <DateFact label={proposal.status === "voting_period" ? "Voting ends" : "Voting ended"} time={proposal.votingEndTime} />
            </>
          ) : (
            <DateFact label={proposal.status === "deposit_period" ? "Deposits end" : "Deposits ended"} time={proposal.depositEndTime} />
          )}
          <Fact label="Block">
            {proposal.submitHeight === null ? (
              "Before the chain's first block"
            ) : (
              <Link href={UrlService.block(proposal.submitHeight)}>{proposal.submitHeight.toLocaleString("en-US")}</Link>
            )}
          </Fact>
          <Fact label="Deposit">{proposal.totalDeposit.length > 0 ? formatCoins(proposal.totalDeposit) : "None"}</Fact>
        </dl>
      </Panel>

      {data && data.deposits.length > 0 && (
        <Panel label="Deposits" className="flex flex-col gap-3.5 px-5 py-5">
          <PanelTitle>Deposits</PanelTitle>
          <ul className="flex flex-col gap-3 text-xs">
            {data.deposits.map(({ depositor, height, amount }) => (
              <li key={`${depositor}-${height}`} className="flex items-baseline justify-between gap-3">
                <ShortAddressLink address={depositor} />
                <span className="text-right font-mono">{formatCoins(amount)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}

function DateFact({ label, time }: { label: string; time: string | null }) {
  return time && <Fact label={label}>{formatDateTime(new Date(time).getTime())}</Fact>;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="flex-none text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right font-mono">{children}</dd>
    </div>
  );
}

function ShortAddressLink({ address }: { address: string }) {
  return (
    <Link href={UrlService.address(address)} title={address} className="font-mono">
      {formatAddress(address)}
    </Link>
  );
}
