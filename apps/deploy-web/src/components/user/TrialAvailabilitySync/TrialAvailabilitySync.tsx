"use client";
import { useEffect, useRef, useState } from "react";

import { useServices } from "@src/context/ServicesProvider";
import { useManagedWallet } from "@src/hooks/useManagedWallet";
import { useUser } from "@src/hooks/useUser";
import type { CustomUserProfile } from "@src/types/user";

export const PROFILE_RECHECK_DELAY_MS = 5_000;

export const SLOW_PROFILE_RECHECK_DELAY_MS = 30_000;

export const MAX_QUICK_PROFILE_RECHECKS = 12;

/** Bounds the re-reads for an account whose activation keeps failing; a refusal can still be recorded minutes after the first load. */
export const MAX_PROFILE_RECHECKS = 70;

export const DEPENDENCIES = { useUser, useManagedWallet, useServices };

type CheckSession = ReturnType<typeof useUser>["checkSession"];

interface Props {
  dependencies?: typeof DEPENDENCIES;
}

/** The trial is granted or refused a moment after the first page load, so the profile is re-read until it or the wallet shows which. */
export function TrialAvailabilitySync({ dependencies: d = DEPENDENCIES }: Props = {}) {
  const { user, checkSession, error } = d.useUser();
  const { wallet, isInitializing, isLookupFailed } = d.useManagedWallet();
  const { logger } = d.useServices();
  const hasApiReportedTrial = useHasApiReportedTrial(user);
  const isWalletKnownMissing = !wallet && !isInitializing && !isLookupFailed;
  const isAwaitingTrialOutcome = !!user?.emailVerified && hasApiReportedTrial && user.isTrialUnavailable !== true && isWalletKnownMissing;
  const settledRecheckCount = useSerialProfileRechecks({ isEnabled: isAwaitingTrialOutcome, checkSession });
  const reportedRecheckCountRef = useRef(0);

  useEffect(
    function reportRecheckThatJustFailed() {
      if (settledRecheckCount === reportedRecheckCountRef.current) return;

      reportedRecheckCountRef.current = settledRecheckCount;
      if (error) logger.error({ event: "TRIAL_AVAILABILITY_PROFILE_RELOAD_FAILED", error });
    },
    [settledRecheckCount, error, logger]
  );

  return null;
}

/** A profile answered while the API is failing carries no trial field, so only an API that has sent the field once is polled, and one that never sends it never is. */
function useHasApiReportedTrial(user: CustomUserProfile | undefined): boolean {
  const [hasApiReportedTrial, setHasApiReportedTrial] = useState(false);
  const isTrialReported = typeof user?.isTrialUnavailable === "boolean";

  useEffect(
    function rememberReportedTrial() {
      if (isTrialReported) setHasApiReportedTrial(true);
    },
    [isTrialReported]
  );

  return hasApiReportedTrial;
}

/** Auth0 keeps whichever profile answer lands last and resolves `checkSession` even when the fetch failed, so a re-read starts only once the previous one settled and the count of settled ones tells when to look at the shared error. */
function useSerialProfileRechecks({ isEnabled, checkSession }: { isEnabled: boolean; checkSession: CheckSession }): number {
  const [settledRecheckCount, setSettledRecheckCount] = useState(0);
  const isRecheckingRef = useRef(false);
  const hasRechecksLeft = settledRecheckCount < MAX_PROFILE_RECHECKS;
  const recheckDelayMs = settledRecheckCount < MAX_QUICK_PROFILE_RECHECKS ? PROFILE_RECHECK_DELAY_MS : SLOW_PROFILE_RECHECK_DELAY_MS;

  useEffect(
    function recheckOnceThePreviousRecheckSettled() {
      if (!isEnabled || !hasRechecksLeft) return;

      const timer = setTimeout(() => {
        if (isRecheckingRef.current) return;

        isRecheckingRef.current = true;
        void checkSession().finally(() => {
          isRecheckingRef.current = false;
          setSettledRecheckCount(count => count + 1);
        });
      }, recheckDelayMs);

      return function stopWaitingToRecheck() {
        clearTimeout(timer);
      };
    },
    [isEnabled, hasRechecksLeft, recheckDelayMs, settledRecheckCount, checkSession]
  );

  return settledRecheckCount;
}
