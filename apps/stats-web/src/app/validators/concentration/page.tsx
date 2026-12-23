import type { Metadata } from "next";

import { ConcentrationView } from "./ConcentrationView";

import { FeatureGate } from "@/components/FeatureGate/FeatureGate";
import { PageContainer } from "@/components/PageContainer";

export const metadata: Metadata = {
  title: "Voting power concentration"
};

export default function ConcentrationPage() {
  return (
    <FeatureGate flag="block_explorer">
      <PageContainer>
        <ConcentrationView />
      </PageContainer>
    </FeatureGate>
  );
}
