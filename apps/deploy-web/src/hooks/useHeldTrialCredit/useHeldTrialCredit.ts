"use client";
import { useTrialStatus } from "@src/components/billing-usage/TrialStatusPanel/useTrialStatus";
import { displaysAsNoCredit } from "@src/components/deployments/ConfigureDeployment/needsFundsVariant/needsFundsVariant";
import { useWalletBalance } from "@src/hooks/useWalletBalance";

export const DEPENDENCIES = { useTrialStatus, useWalletBalance };

/** The USD of an open trial's credit its own open deployments hold, or undefined when there is none to speak of. */
export function useHeldTrialCredit({ dependencies: d = DEPENDENCIES }: { dependencies?: typeof DEPENDENCIES } = {}): number | undefined {
  const { isTrialing, isExpired } = d.useTrialStatus();
  const heldUsd = d.useWalletBalance().balance?.totalDeploymentEscrowUSD;

  return isTrialing && !isExpired && heldUsd !== undefined && !displaysAsNoCredit(heldUsd) ? heldUsd : undefined;
}
