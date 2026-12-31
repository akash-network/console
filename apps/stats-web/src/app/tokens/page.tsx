import type { Metadata } from "next";

import { TokensView } from "./TokensView";

import { FeatureGate } from "@/components/FeatureGate/FeatureGate";
import { PageContainer } from "@/components/PageContainer";

export const metadata: Metadata = {
  title: "Tokens on Akash"
};

export default function TokensPage() {
  return (
    <FeatureGate flag="block_explorer">
      <PageContainer>
        <TokensView />
      </PageContainer>
    </FeatureGate>
  );
}
