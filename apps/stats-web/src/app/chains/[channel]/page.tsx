import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ChainRouteView } from "./ChainRouteView";

import { FeatureGate } from "@/components/FeatureGate/FeatureGate";
import { PageContainer } from "@/components/PageContainer";
import { channelName, parseChannel } from "@/lib/chainRoutes/chainRoutes";

type ChainRoutePageProps = { params: Promise<{ channel: string }> };

export async function generateMetadata({ params }: ChainRoutePageProps): Promise<Metadata> {
  const channel = parseChannel((await params).channel);
  return { title: channel === undefined ? "Chains connected to Akash" : `Route over ${channelName(channel)}` };
}

export default async function ChainRoutePage({ params }: ChainRoutePageProps) {
  const channel = parseChannel((await params).channel);
  if (channel === undefined) notFound();

  return (
    <FeatureGate flag="block_explorer">
      <PageContainer>
        <ChainRouteView channel={channel} />
      </PageContainer>
    </FeatureGate>
  );
}
