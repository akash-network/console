import { useWallet } from "@src/context/WalletProvider";
import { useFlag } from "@src/hooks/useFlag";

export const DEPENDENCIES = { useWallet, useFlag };

/**
 * Whether managed-wallet trial restrictions apply on the configure screen: a trial user — or one whose
 * wallet hasn't provisioned yet (`isTrialing || !isWalletReady`) — is subject to the trial's limits.
 * Readiness is read as `hasWallet` (a pure context read), since the trial is already provisioned once
 * by the `DeploymentFlowProvider` on this screen. What a restriction actually blocks (e.g. specific GPU models) is decided by the consumer,
 * except `isGpuLocked`, which says the trial can't deploy on any GPU, though it can still request bids for one.
 */
export function useTrialGate(dependencies: typeof DEPENDENCIES = DEPENDENCIES) {
  const { isTrialing, hasWallet } = dependencies.useWallet();
  const isTrialGpuDisabled = dependencies.useFlag("trial_gpu_disabled");
  const isRestricted = isTrialing || !hasWallet;
  return { isRestricted, isWalletReady: hasWallet, isGpuLocked: isRestricted && isTrialGpuDisabled };
}
