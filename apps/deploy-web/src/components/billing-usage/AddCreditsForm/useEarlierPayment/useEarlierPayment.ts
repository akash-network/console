import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { StripeService } from "@akashnetwork/http-sdk";

import type { TopUpAttemptKey } from "../useTopUpAttemptKey/useTopUpAttemptKey";
import type { EarlierPaymentOutcome } from "./findEarlierPayment";
import { findEarlierPayment } from "./findEarlierPayment";

const RECHECK_INTERVAL_MS = 3_000;

const SLOW_RECHECK_INTERVAL_MS = 30_000;

/** A card payment is decided well within this, so one still undecided is with the bank and must not hold other payments any longer. */
export const EARLIER_PAYMENT_HOLD_MS = 5 * 60_000;

/** Only these prove the attempt can't charge any more, so only these may forget the key that keeps a retry from charging twice. */
const SETTLED_OUTCOMES = new Set<EarlierPaymentOutcome>(["paid", "refunded", "not_charged"]);

const UNDECIDED_OUTCOMES = new Set<EarlierPaymentOutcome>(["pending", "not_recorded"]);

const UNFINISHED_SETUP_STORAGE_KEY = "add-credits-unfinished-setup";

interface UnfinishedSetup {
  userId: string;
  amount: number;
}

export interface EarlierPayment {
  amount: number;
  outcome: EarlierPaymentOutcome | "checking";
}

interface UseEarlierPaymentInput {
  userId: string | undefined;
  /** Until it is known which organization pays, an attempt can't be told apart from another organization's. */
  isPayerKnown: boolean;
  stripe: Pick<StripeService, "getCustomerTransactions">;
  attempt: TopUpAttemptKey;
  onPaid: () => void;
}

export interface UseEarlierPayment {
  earlierPayment: EarlierPayment | null;
  /** Whether an earlier payment may still charge the user or already did, so that paying another way now could charge them twice. */
  holdsAnotherPayment(): Promise<boolean>;
  watch(): void;
  /** Stops watching and drops what was shown, as the user is paying again. */
  dismiss(): void;
  rememberSetup(amount: number): void;
  forgetSetup(): void;
}

/** Finds out what became of a payment the user left or stopped waiting for. */
export function useEarlierPayment({ userId, isPayerKnown, stripe, attempt, onPaid }: UseEarlierPaymentInput): UseEarlierPayment {
  const [isWatching, setIsWatching] = useState(true);
  const [earlierPayment, setEarlierPayment] = useState<EarlierPayment | null>(() => (isPayerKnown ? findLeftPayment(userId, attempt) : null));
  const hasLookedForLeftPaymentRef = useRef(false);
  const settledRef = useRef<{ key: string; outcome: EarlierPaymentOutcome } | null>(null);
  const onPaidRef = useRef(onPaid);
  onPaidRef.current = onPaid;

  const check = useCallback(
    async (isCurrent: () => boolean = () => true) => {
      const unresolved = userId ? attempt.getUnresolved(userId) : null;
      if (!unresolved) return null;

      const found = await findEarlierPayment(stripe, unresolved);
      if (!isCurrent()) return null;

      const settledOutcome = settledRef.current?.key === unresolved.key ? settledRef.current.outcome : undefined;
      const outcome = found === "paid" ? found : settledOutcome ?? found;
      if (SETTLED_OUTCOMES.has(outcome) && outcome !== settledOutcome) {
        settledRef.current = { key: unresolved.key, outcome };
        attempt.clear(unresolved.key);
        if (outcome === "paid") onPaidRef.current();
      }
      setEarlierPayment({ amount: unresolved.amount, outcome });
      return { outcome, isHeld: outcome === "pending" && Date.now() - unresolved.sentAt < EARLIER_PAYMENT_HOLD_MS };
    },
    [userId, stripe, attempt]
  );

  useEffect(
    function showLeftPaymentOncePayerIsKnown() {
      if (!isPayerKnown || hasLookedForLeftPaymentRef.current) return;
      hasLookedForLeftPaymentRef.current = true;
      setEarlierPayment(findLeftPayment(userId, attempt));
      clearUnfinishedSetup();
    },
    [isPayerKnown, userId, attempt]
  );

  useEffect(
    function watchUntilDecided() {
      if (!isWatching || !isPayerKnown) return;
      let isCurrent = true;
      let recheck: ReturnType<typeof setTimeout> | undefined;

      void (async function checkAgainWhilePending() {
        const checked = await check(() => isCurrent);
        if (checked && UNDECIDED_OUTCOMES.has(checked.outcome))
          recheck = setTimeout(checkAgainWhilePending, checked.isHeld ? RECHECK_INTERVAL_MS : SLOW_RECHECK_INTERVAL_MS);
      })();

      return function stopWatching() {
        isCurrent = false;
        clearTimeout(recheck);
      };
    },
    [isWatching, isPayerKnown, check]
  );

  const holdsAnotherPayment = useCallback(async () => {
    const checked = await check();
    if (checked?.isHeld) setIsWatching(true);
    return !!checked && (checked.isHeld || checked.outcome === "paid");
  }, [check]);

  const watch = useCallback(() => {
    setEarlierPayment(findLeftPayment(userId, attempt));
    clearUnfinishedSetup();
    setIsWatching(true);
  }, [userId, attempt]);

  const dismiss = useCallback(() => {
    hasLookedForLeftPaymentRef.current = true;
    setEarlierPayment(null);
    setIsWatching(false);
  }, []);

  const rememberSetup = useCallback(
    (amount: number) => {
      if (userId) writeUnfinishedSetup({ userId, amount });
    },
    [userId]
  );

  return useMemo(
    () => ({ earlierPayment, holdsAnotherPayment, watch, dismiss, rememberSetup, forgetSetup: clearUnfinishedSetup }),
    [earlierPayment, holdsAnotherPayment, watch, dismiss, rememberSetup]
  );
}

/** A payment left before its payment method was confirmed never reached the API, so it is known not to have charged. */
function findLeftPayment(userId: string | undefined, attempt: TopUpAttemptKey): EarlierPayment | null {
  if (!userId) return null;
  const unresolved = attempt.getUnresolved(userId);
  if (unresolved) return { amount: unresolved.amount, outcome: "checking" };

  const setup = readUnfinishedSetup();
  return setup?.userId === userId ? { amount: setup.amount, outcome: "not_charged" } : null;
}

/** sessionStorage access throws in some privacy modes; remembering a payment is best-effort and must never break the purchase flow. */
function safeSessionStorage<T>(operation: () => T): T | undefined {
  try {
    return operation();
  } catch {
    return undefined;
  }
}

function readUnfinishedSetup(): UnfinishedSetup | null {
  return safeSessionStorage(() => JSON.parse(window.sessionStorage.getItem(UNFINISHED_SETUP_STORAGE_KEY) ?? "null") as UnfinishedSetup | null) ?? null;
}

function writeUnfinishedSetup(setup: UnfinishedSetup): void {
  safeSessionStorage(() => window.sessionStorage.setItem(UNFINISHED_SETUP_STORAGE_KEY, JSON.stringify(setup)));
}

function clearUnfinishedSetup(): void {
  safeSessionStorage(() => window.sessionStorage.removeItem(UNFINISHED_SETUP_STORAGE_KEY));
}
