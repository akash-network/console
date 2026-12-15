import { useManagedWallet } from "@src/hooks/useManagedWallet";
import { useUser } from "@src/hooks/useUser";

export const DEPENDENCIES = { useUser, useManagedWallet };

/** The profile can lag a payment that activated the wallet, so a wallet in hand always wins over it. */
export function useIsTrialUnavailable({ dependencies: d = DEPENDENCIES }: { dependencies?: typeof DEPENDENCIES } = {}): boolean {
  const { user } = d.useUser();
  const { wallet, isInitializing, isLookupFailed } = d.useManagedWallet();

  return !!user?.isTrialUnavailable && !wallet && !isInitializing && !isLookupFailed;
}
