import type { Metadata } from "next";

import { ValidatorsView } from "./ValidatorsView";

import { PageContainer } from "@/components/PageContainer";

export const metadata: Metadata = {
  title: "Validators"
};

export default async function ValidatorsPage() {
  return (
    <PageContainer>
      <ValidatorsView />
    </PageContainer>
  );
}
