import type { Metadata } from "next";

import AddressLayout from "../AddressLayout";
import { AddressActivityView } from "./AddressActivityView";

import { FeatureGate } from "@/components/FeatureGate/FeatureGate";

type AddressActivityPageProps = { params: Promise<{ address: string }> };

export async function generateMetadata({ params }: AddressActivityPageProps): Promise<Metadata> {
  return { title: `Balance and activity of ${(await params).address}` };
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
