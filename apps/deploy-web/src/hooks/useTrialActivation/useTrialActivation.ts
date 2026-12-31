import { useEffect, useState } from "react";

import { useManagedWallet } from "@src/hooks/useManagedWallet";
import { useUser } from "@src/hooks/useUser";

export const SLOW_TRIAL_ACTIVATION_MS = 60_000;

export const DEPENDENCIES = { useUser, useManagedWallet };

/** A personal wallet is listed only once activated, so a verified account with neither a wallet nor a refusal is still waiting on its trial. */
export function useTrialActivation({ dependencies: d = DEPENDENCIES }: { dependencies?: typeof DEPENDENCIES } = {}) {
  const { user } = d.useUser();
  const { wallet, isInitializing, isLookupFailed } = d.useManagedWallet();
  const [isPastSlowThreshold, setIsPastSlowThreshold] = useState(false);
  const isRestricted = user?.accountStatus === "suspended" || user?.accountStatus === "terminated";
  const isActivating = !!user?.userId && !!user.emailVerified && !user.isTrialUnavailable && !isRestricted && !wallet && !isInitializing && !isLookupFailed;

  useEffect(
    function markActivationSlowAfterAWhile() {
      if (!isActivating) return;

      const timer = setTimeout(() => setIsPastSlowThreshold(true), SLOW_TRIAL_ACTIVATION_MS);

      return function restartTheWait() {
        clearTimeout(timer);
        setIsPastSlowThreshold(false);
      };
    },
    [isActivating]
  );

  return { isActivating, isSlow: isActivating && isPastSlowThreshold };
}
