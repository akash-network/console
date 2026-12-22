import type { Metadata } from "next";

import { ExplorerOverview } from "./ExplorerOverview";

import { FeatureGate } from "@/components/FeatureGate/FeatureGate";
import { PageContainer } from "@/components/PageContainer";

export const metadata: Metadata = {
  title: "Explorer"
};

export default function ExplorerPage() {
  return (
    <FeatureGate flag="block_explorer">
      <PageContainer>
        <ExplorerOverview />
      </PageContainer>
    </FeatureGate>
  );
}
