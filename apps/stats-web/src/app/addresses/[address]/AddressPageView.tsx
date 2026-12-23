"use client";
import { AddressHoldingsView } from "./AddressHoldingsView";
import { AddressInfo } from "./AddressInfo";
import { AssetAllocation } from "./AssetAllocation";
import { AssetList } from "./AssetList";
import { LatestTransactions } from "./LatestTransactions";

import { Title } from "@/components/Title";
import { useFlag } from "@/hooks/useFlag";
import type { AddressDetail } from "@/types";

export function AddressPageView({ address, addressDetail }: { address: string; addressDetail: AddressDetail | null }) {
  if (useFlag("block_explorer")) return <AddressHoldingsView address={address} latestTransactions={addressDetail?.latestTransactions ?? []} />;

  if (!addressDetail) {
    return <div className="py-8 text-center text-muted-foreground">Address not found or not indexed yet. Please check the address and try again.</div>;
  }

  return (
    <>
      <AddressInfo address={address} addressDetail={addressDetail} />

      <div className="mt-4">
        <Title subTitle className="mb-4">
          Assets
        </Title>
        <div className="grid h-full grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
          <div className="col-span-1">
            <AssetList addressDetail={addressDetail} />
          </div>
          <div className="col-span-1 md:col-span-3">
            <AssetAllocation addressDetail={addressDetail} />
          </div>
        </div>
      </div>

      <div className="mt-4">
        <Title subTitle className="mb-4">
          Latest Transactions
        </Title>

        <LatestTransactions transactions={addressDetail.latestTransactions} />
      </div>
    </>
  );
}
