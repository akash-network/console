import type { Metadata } from "next";

import { ValidatorView } from "../ValidatorView";

import { FeatureGate } from "@/components/FeatureGate/FeatureGate";
import { PageContainer } from "@/components/PageContainer";

type ValidatorVotesPageProps = { params: Promise<{ address: string }> };

export async function generateMetadata({ params }: ValidatorVotesPageProps): Promise<Metadata> {
  return { title: `Votes of validator ${(await params).address}` };
}

export default async function ValidatorVotesPage({ params }: ValidatorVotesPageProps) {
  const { address } = await params;

  return (
    <FeatureGate flag="block_explorer">
      <PageContainer>
        <ValidatorView operatorAddress={address} section="votes" />
      </PageContainer>
    </FeatureGate>
  );
}
