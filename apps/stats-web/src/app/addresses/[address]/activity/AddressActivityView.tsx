"use client";
import { ActivityPanel } from "./ActivityPanel";
import { BalancePanel } from "./BalancePanel";

import { UAKT_DENOM } from "@/config/denom.config";
import { tokenLabel } from "@/lib/coins/coins";
import { useAddressHoldings, useTokenUnits } from "@/queries";

export interface TokenOption {
  denom: string;
  label: string;
}

export function AddressActivityView({ address }: { address: string }) {
  const { data: holdings } = useAddressHoldings(address);
  const units = useTokenUnits();
  const heldDenoms = holdings?.tokens.map(({ denom }) => denom) ?? [];
  const tokens = [...new Set([UAKT_DENOM, "uact", ...heldDenoms])].map(denom => ({ denom, label: tokenLabel(denom, units) }));

  return (
    <div className="flex flex-col gap-4">
      <BalancePanel address={address} tokens={tokens} />
      <ActivityPanel address={address} tokens={tokens} />
    </div>
  );
}
