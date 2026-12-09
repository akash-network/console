"use client";
import { useEffect, useRef } from "react";

import { useServices } from "@src/context/ServicesProvider";
import { useManagedWallet } from "@src/hooks/useManagedWallet";
import { useUser } from "@src/hooks/useUser";

export const PROFILE_RECHECK_INTERVAL_MS = 5_000;

/** Bounds the re-reads for an account whose activation keeps failing, which shows neither a wallet nor a refusal. */
export const MAX_PROFILE_RECHECKS = 12;

export const DEPENDENCIES = { useUser, useManagedWallet, useServices };

interface Props {
  dependencies?: typeof DEPENDENCIES;
}

/** The trial is granted or refused a moment after the first page load, so the profile is re-read until it or the wallet shows which; a profile without the field comes from an API that never sets it and is left alone. */
export function TrialAvailabilitySync({ dependencies: d = DEPENDENCIES }: Props = {}) {
  const { user, checkSession } = d.useUser();
  const { wallet, isInitializing, isLookupFailed } = d.useManagedWallet();
  const { logger } = d.useServices();
  const recheckCountRef = useRef(0);
  const isAwaitingTrialOutcome = !!user?.emailVerified && user.isTrialUnavailable === false && !wallet && !isInitializing && !isLookupFailed;

  useEffect(
    function recheckProfileWhileTrialOutcomeIsPending() {
      if (!isAwaitingTrialOutcome) return;

      const timer = setInterval(() => {
        if (recheckCountRef.current >= MAX_PROFILE_RECHECKS) {
          clearInterval(timer);
          return;
        }

        recheckCountRef.current += 1;
        checkSession().catch(error => logger.error({ event: "TRIAL_AVAILABILITY_PROFILE_RELOAD_FAILED", error }));
      }, PROFILE_RECHECK_INTERVAL_MS);

      return function stopRechecking() {
        clearInterval(timer);
      };
    },
    [isAwaitingTrialOutcome, checkSession, logger]
  );

  return null;
}
