import type { Metadata } from "next";

import { TokenPageView } from "./TokenPageView";

import { FeatureGate } from "@/components/FeatureGate/FeatureGate";
import { PageContainer } from "@/components/PageContainer";

type TokenPageProps = { params: Promise<{ denom: string[] }> };

export async function generateMetadata({ params }: TokenPageProps): Promise<Metadata> {
  return { title: `Token ${await readDenom(params)}` };
}

export default async function TokenPage({ params }: TokenPageProps) {
  return (
    <FeatureGate flag="block_explorer">
      <PageContainer>
        <TokenPageView denom={await readDenom(params)} />
      </PageContainer>
    </FeatureGate>
  );
}

/** A denom holds slashes of its own, such as `ibc/…`, so it takes up more than one segment. */
async function readDenom(params: TokenPageProps["params"]) {
  return (await params).denom.map(decodeURIComponent).join("/");
}
