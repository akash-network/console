"use client";
import { ProposalStatusLabel } from "../ProposalStatusLabel";
import { ProposalFactsPanel } from "./ProposalFactsPanel";
import { ProposalMessagesPanel } from "./ProposalMessagesPanel";
import { ProposalResultPanel } from "./ProposalResultPanel";
import { ProposalVotesPanel } from "./ProposalVotesPanel";

import { Link } from "@/components/Link/Link";
import { Eyebrow, LoadError, Panel } from "@/components/stats/Panel";
import { UntrustedMarkdown } from "@/components/UntrustedMarkdown/UntrustedMarkdown";
import { isOpenProposal, PROPOSAL_KIND_LABELS, proposalTitle } from "@/lib/proposals";
import { UrlService } from "@/lib/urlUtils";
import { cn } from "@/lib/utils";
import { useProposal } from "@/queries";
import type { ProposalDetail } from "@/services/explorer-api/explorer-api.service";

export type ProposalSection = "description" | "votes";

export function ProposalView({ id, section }: { id: number; section: ProposalSection }) {
  const { data: proposal, isError, refetch } = useProposal(id);

  return (
    <div className="flex flex-col gap-5 pt-7">
      <Link href={UrlService.proposals()} className="w-fit text-xs font-medium text-muted-foreground hover:text-akash hover:no-underline">
        ← All proposals
      </Link>

      {proposal === undefined && isError && <LoadError subject={`proposal #${id}`} onRetry={() => refetch()} />}
      {proposal === undefined && !isError && <LoadingProposal />}
      {proposal === null && <p className="py-20 text-center text-sm text-muted-foreground">There is no proposal #{id}.</p>}

      {proposal && (
        <>
          <header className="flex flex-col gap-3">
            <Eyebrow>
              #{proposal.id} · {PROPOSAL_KIND_LABELS[proposal.kind]}
              {proposal.expedited && " · Expedited"}
            </Eyebrow>
            <h1 className="text-2xl font-semibold leading-tight tracking-[-0.025em] sm:text-[28px]">{proposalTitle(proposal)}</h1>
            <ProposalStatusLabel status={proposal.status} />
          </header>

          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
            <div className="flex min-w-0 flex-col gap-4">
              <ProposalResultPanel proposal={proposal} />
              <SectionNav id={id} section={section} />
              {section === "votes" ? <ProposalVotesPanel proposalId={id} isOpen={isOpenProposal(proposal)} /> : <ProposalContent proposal={proposal} />}
            </div>
            <ProposalFactsPanel proposal={proposal} />
          </div>
        </>
      )}
    </div>
  );
}

function SectionNav({ id, section }: { id: number; section: ProposalSection }) {
  const links: Array<{ section: ProposalSection; label: string; href: string }> = [
    { section: "description", label: "Description", href: UrlService.proposal(id) },
    { section: "votes", label: "Votes", href: UrlService.proposalVotes(id) }
  ];

  return (
    <nav aria-label="Proposal" className="flex gap-5 border-b text-[13px] font-medium">
      {links.map(link => (
        <Link
          key={link.section}
          href={link.href}
          scroll={false}
          aria-current={link.section === section ? "page" : undefined}
          className={cn(
            "-mb-px border-b-2 py-2.5 transition-colors hover:text-foreground hover:no-underline",
            link.section === section ? "border-akash text-foreground" : "border-transparent text-muted-foreground"
          )}
        >
          {link.label}
        </Link>
      ))}
    </nav>
  );
}

function ProposalContent({ proposal }: { proposal: ProposalDetail }) {
  return (
    <>
      <Panel label="Description" className="px-5 py-5 sm:px-6">
        {proposal.summary ? (
          <UntrustedMarkdown>{proposal.summary}</UntrustedMarkdown>
        ) : (
          <p className="text-sm text-muted-foreground">The author left no description.</p>
        )}
      </Panel>
      {proposal.messages.length > 0 && <ProposalMessagesPanel messages={proposal.messages} />}
    </>
  );
}

function LoadingProposal() {
  return (
    <div aria-label="Loading the proposal" aria-busy className="flex flex-col gap-4">
      <div className="h-8 w-2/3 animate-pulse rounded bg-nested" />
      <div className="h-52 animate-pulse rounded-lg bg-nested" />
      <div className="h-80 animate-pulse rounded-lg bg-nested" />
    </div>
  );
}
