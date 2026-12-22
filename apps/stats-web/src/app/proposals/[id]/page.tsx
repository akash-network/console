import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ProposalView } from "./ProposalView";

import { FeatureGate } from "@/components/FeatureGate/FeatureGate";
import { PageContainer } from "@/components/PageContainer";
import { parseProposalId } from "@/lib/proposals";

type ProposalPageProps = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: ProposalPageProps): Promise<Metadata> {
  const id = parseProposalId((await params).id);

  return { title: id ? `Proposal #${id}` : "Proposal" };
}

export default async function ProposalPage({ params }: ProposalPageProps) {
  const id = parseProposalId((await params).id);

  if (!id) notFound();

  return (
    <FeatureGate flag="block_explorer">
      <PageContainer>
        <ProposalView id={id} section="description" />
      </PageContainer>
    </FeatureGate>
  );
}
