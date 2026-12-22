import type { Metadata } from "next";

import { ValidatorView } from "../ValidatorView";

import { FeatureGate } from "@/components/FeatureGate/FeatureGate";
import { PageContainer } from "@/components/PageContainer";

export const metadata: Metadata = {
  title: "Validator votes"
};

export default async function ValidatorVotesPage({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;

  return (
    <FeatureGate flag="block_explorer">
      <PageContainer>
        <ValidatorView operatorAddress={address} section="votes" />
      </PageContainer>
    </FeatureGate>
  );
}
