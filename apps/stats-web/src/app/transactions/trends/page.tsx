import type { Metadata } from "next";

import { TransactionTrendsView } from "./TransactionTrendsView";

import { FeatureGate } from "@/components/FeatureGate/FeatureGate";
import { PageContainer } from "@/components/PageContainer";

export const metadata: Metadata = {
  title: "Transaction trends"
};

export default function TransactionTrendsPage() {
  return (
    <FeatureGate flag="block_explorer">
      <PageContainer>
        <TransactionTrendsView />
      </PageContainer>
    </FeatureGate>
  );
}
