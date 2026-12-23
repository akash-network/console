import { Suspense } from "react";
import type { Metadata } from "next";

import { TransactionsView } from "./TransactionsView";

import { PageContainer } from "@/components/PageContainer";

export const metadata: Metadata = {
  title: "Transactions"
};

export default function TransactionsPage() {
  return (
    <PageContainer>
      <Suspense>
        <TransactionsView />
      </Suspense>
    </PageContainer>
  );
}
