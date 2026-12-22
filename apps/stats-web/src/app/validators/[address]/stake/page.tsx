import type { Metadata } from "next";

import { ValidatorView } from "../ValidatorView";

import { FeatureGate } from "@/components/FeatureGate/FeatureGate";
import { PageContainer } from "@/components/PageContainer";

type ValidatorStakePageProps = { params: Promise<{ address: string }> };

export async function generateMetadata({ params }: ValidatorStakePageProps): Promise<Metadata> {
  return { title: `Stake with validator ${(await params).address}` };
}

export default async function ValidatorStakePage({ params }: ValidatorStakePageProps) {
  const { address } = await params;

  return (
    <FeatureGate flag="block_explorer">
      <PageContainer>
        <ValidatorView operatorAddress={address} section="stake" />
      </PageContainer>
    </FeatureGate>
  );
}
