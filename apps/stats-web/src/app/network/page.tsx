import type { Metadata } from "next";

import { NetworkView } from "./NetworkView";

import { FeatureGate } from "@/components/FeatureGate/FeatureGate";
import { PageContainer } from "@/components/PageContainer";

export const metadata: Metadata = {
  title: "Network settings"
};

export default function NetworkPage() {
  return (
    <FeatureGate flag="block_explorer">
      <PageContainer>
        <NetworkView />
      </PageContainer>
    </FeatureGate>
  );
}
