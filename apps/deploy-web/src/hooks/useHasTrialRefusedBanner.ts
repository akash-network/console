import { useIsTrialUnavailable } from "./useIsTrialUnavailable/useIsTrialUnavailable";
import { useManagedWallet } from "./useManagedWallet";

export const DEPENDENCIES = { useManagedWallet, useIsTrialUnavailable };

export function useHasTrialRefusedBanner(dependencies: typeof DEPENDENCIES = DEPENDENCIES) {
  const { wallet } = dependencies.useManagedWallet();
  const isTrialUnavailable = dependencies.useIsTrialUnavailable();

  return !!wallet?.isTrialRefused || isTrialUnavailable;
}
