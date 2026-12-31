import type { Metadata } from "next";

import { HoldersView } from "./HoldersView";

import { FeatureGate } from "@/components/FeatureGate/FeatureGate";
import { PageContainer } from "@/components/PageContainer";

export const metadata: Metadata = {
  title: "Largest AKT holders"
};

export default function AccountsPage() {
  return (
    <FeatureGate flag="block_explorer">
      <PageContainer>
        <HoldersView />
      </PageContainer>
    </FeatureGate>
  );
}
