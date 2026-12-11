import type { Metadata } from "next";

import { FrozenWalletsContainer } from "./FrozenWalletsContainer";

import { PageContainer } from "@/components/PageContainer";

export const metadata: Metadata = {
  title: "Frozen Wallets Stats"
};

export default function FrozenWalletsPage() {
  return (
    <PageContainer>
      <FrozenWalletsContainer />
    </PageContainer>
  );
}
