import type { Metadata } from "next";

import { BlocksView } from "./BlocksView";

import { PageContainer } from "@/components/PageContainer";
import { parseBlockHeight } from "@/lib/blockPages/blockPages";

export const metadata: Metadata = {
  title: "Blocks"
};

type BlocksPageProps = { searchParams: Promise<{ before?: string | string[] }> };

export default async function BlocksPage({ searchParams }: BlocksPageProps) {
  const { before } = await searchParams;

  return (
    <PageContainer>
      <div className="mx-auto max-w-[1100px] pt-7">
        <BlocksView before={parseBlockHeight([before].flat()[0])} />
      </div>
    </PageContainer>
  );
}
