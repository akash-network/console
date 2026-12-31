import type { Metadata } from "next";

import { ChainsView } from "./ChainsView";

import { FeatureGate } from "@/components/FeatureGate/FeatureGate";
import { PageContainer } from "@/components/PageContainer";

export const metadata: Metadata = {
  title: "Chains connected to Akash"
};

export default function ChainsPage() {
  return (
    <FeatureGate flag="block_explorer">
      <PageContainer>
        <ChainsView />
      </PageContainer>
    </FeatureGate>
  );
}
