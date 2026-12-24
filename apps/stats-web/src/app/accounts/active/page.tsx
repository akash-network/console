import type { Metadata } from "next";

import { ActiveAccountsView } from "./ActiveAccountsView";

import { FeatureGate } from "@/components/FeatureGate/FeatureGate";
import { PageContainer } from "@/components/PageContainer";

export const metadata: Metadata = {
  title: "Active accounts"
};

export default function ActiveAccountsPage() {
  return (
    <FeatureGate flag="block_explorer">
      <PageContainer>
        <ActiveAccountsView />
      </PageContainer>
    </FeatureGate>
  );
}
