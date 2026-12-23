import type { Metadata } from "next";

import AddressLayout from "../AddressLayout";
import { AddressActivityView } from "./AddressActivityView";

import { FeatureGate } from "@/components/FeatureGate/FeatureGate";
import { UrlService } from "@/lib/urlUtils";

type AddressActivityPageProps = { params: Promise<{ address: string }> };

export async function generateMetadata({ params }: AddressActivityPageProps): Promise<Metadata> {
  const { address } = await params;
  const url = `https://stats.akash.network${UrlService.addressActivity(address)}`;

  return {
    title: `Balance and activity of ${address}`,
    alternates: {
      canonical: url
    },
    openGraph: {
      url
    }
  };
}

export default async function AddressActivityPage({ params }: AddressActivityPageProps) {
  const { address } = await params;

  return (
    <FeatureGate flag="block_explorer">
      <AddressLayout page="activity" address={address}>
        <AddressActivityView address={address} />
      </AddressLayout>
    </FeatureGate>
  );
}
