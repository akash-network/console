import { Suspense } from "react";
import type { Metadata } from "next";

import { ProposalsTable } from "./ProposalsTable";

import { FeatureGate } from "@/components/FeatureGate/FeatureGate";
import { PageContainer } from "@/components/PageContainer";

export const metadata: Metadata = {
  title: "Proposals"
};

export default function ProposalsPage() {
  return (
    <FeatureGate flag="block_explorer">
      <PageContainer>
        <Suspense>
          <ProposalsTable />
        </Suspense>
      </PageContainer>
    </FeatureGate>
  );
}
