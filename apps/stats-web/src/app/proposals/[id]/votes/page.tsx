import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ProposalView } from "../ProposalView";

import { FeatureGate } from "@/components/FeatureGate/FeatureGate";
import { PageContainer } from "@/components/PageContainer";
import { parseProposalId } from "@/lib/proposals";

type ProposalVotesPageProps = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: ProposalVotesPageProps): Promise<Metadata> {
  const id = parseProposalId((await params).id);

  return { title: id ? `Votes on proposal #${id}` : "Proposal votes" };
}

export default async function ProposalVotesPage({ params }: ProposalVotesPageProps) {
  const id = parseProposalId((await params).id);

  if (!id) notFound();

  return (
    <FeatureGate flag="block_explorer">
      <PageContainer>
        <ProposalView id={id} section="votes" />
      </PageContainer>
    </FeatureGate>
  );
}
