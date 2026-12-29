import { useCallback, useMemo, useRef } from "react";

interface StoredAttempt {
  key: string;
  amountCents: number;
  paymentMethodId: string;
  userId: string;
  /** The organization that pays; missing on an attempt sent while it was not known. */
  organizationId?: string;
  createdAt: number;
  /** When the attempt was last sent without an answer, or 0 once nothing of it is still on its way. */
  sentAt?: number;
  /** What `sentAt` was before the last retry, since an answer to that retry says nothing about an earlier delivery. */
  sentAtBeforeRetry?: number;
  walletType?: string;
}

export interface UnresolvedAttempt {
  key: string;
  amount: number;
  paymentMethodId: string;
  sentAt: number;
}

export interface ResolveAttemptInput {
  userId: string;
  amount: number;
  paymentMethodId: string;
  walletType?: string;
}

export interface TopUpAttemptKey {
  /**
   * Reuses the in-memory key while the purchase params are unchanged (a retry of the same attempt),
   * rehydrates a matching persisted key after a remount, and only otherwise mints a fresh one.
   */
  resolve(input: ResolveAttemptInput): string;
  /** Forgets the current attempt once it has concluded (polling confirmed settlement) so the next purchase mints a fresh key. */
  clear(): void;
  /** Forgets the attempt only when the error proves it is dead, so a retry after an unknown-outcome failure replays the same key. */
  clearIfConcluded(error: unknown): void;
  getWalletAttempt(input: { userId: string; amount: number }): { paymentMethodId: string; type: string } | null;
  /** The attempt whose outcome is still unknown, whatever its amount or payment method. */
  getUnresolved(userId: string): UnresolvedAttempt | null;
  /** Records that the API answered the last delivery of the attempt, so only an earlier one can still be on its way. */
  markAnswered(): void;
}

/** Attempt keys persist per tab so closing and reopening the errored sheet (which unmounts the form) retries the same attempt instead of minting a fresh charge. */
const ATTEMPT_STORAGE_KEY = "add-credits-attempt";

/** A stored attempt older than this is treated as a new purchase, not a retry. It matches Stripe's 24h replay window: expiring sooner would mint a fresh key (and possibly a duplicate charge) while the original attempt could still settle. */
const ATTEMPT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Owns the replay-safe idempotency key for a single top-up charge attempt. The key survives
 * unknown-outcome failures (and remounts, via sessionStorage) and rotates only when the attempt
 * concludes (polling confirmed settlement, a definitive 402 decline, or a 409 key mismatch) or its
 * params change, so a retried slow charge replays the original attempt instead of charging again.
 */
export function useTopUpAttemptKey({ organizationId }: { organizationId?: string }): TopUpAttemptKey {
  const attemptRef = useRef<StoredAttempt | null>(null);

  const remember = useCallback((next: StoredAttempt) => {
    attemptRef.current = next;
    writeStoredAttempt(next);
  }, []);

  const findAttempt = useCallback(
    (input: Omit<AttemptParams, "organizationId">) => {
      const current = attemptRef.current;
      const params = { ...input, organizationId };
      return current && isCurrentAttempt(current, params) ? current : readStoredAttempt(params);
    },
    [organizationId]
  );

  const resolve = useCallback(
    ({ userId, amount, paymentMethodId, walletType }: ResolveAttemptInput): string => {
      const amountCents = toCents(amount);
      const now = Date.now();
      const earlier = findAttempt({ userId, amountCents, paymentMethodId });
      const next = earlier ?? {
        key: crypto.randomUUID(),
        amountCents,
        paymentMethodId,
        userId,
        organizationId,
        walletType,
        createdAt: now
      };
      remember({ ...next, sentAt: now, sentAtBeforeRetry: earlier ? earlier.sentAt ?? earlier.createdAt : 0 });
      return next.key;
    },
    [findAttempt, remember, organizationId]
  );

  const getWalletAttempt = useCallback(
    ({ userId, amount }: { userId: string; amount: number }) => {
      const pending = findAttempt({ userId, amountCents: toCents(amount) });
      return pending?.walletType ? { paymentMethodId: pending.paymentMethodId, type: pending.walletType } : null;
    },
    [findAttempt]
  );

  const getUnresolved = useCallback(
    (userId: string) => {
      const unresolved = findAttempt({ userId });
      if (!unresolved) return null;
      const { key, amountCents, paymentMethodId, createdAt, sentAt = createdAt } = unresolved;
      return { key, amount: amountCents / 100, paymentMethodId, sentAt };
    },
    [findAttempt]
  );

  const markAnswered = useCallback(() => {
    if (attemptRef.current) remember({ ...attemptRef.current, sentAt: attemptRef.current.sentAtBeforeRetry ?? 0, sentAtBeforeRetry: 0 });
  }, [remember]);

  const clear = useCallback(() => {
    attemptRef.current = null;
    clearStoredAttempt();
  }, []);

  const clearIfConcluded = useCallback(
    (error: unknown) => {
      if (isConcludedError(error)) {
        clear();
      }
    },
    [clear]
  );

  return useMemo(
    () => ({ resolve, clear, clearIfConcluded, getWalletAttempt, getUnresolved, markAnswered }),
    [resolve, clear, clearIfConcluded, getWalletAttempt, getUnresolved, markAnswered]
  );
}

interface AttemptParams {
  userId: string;
  organizationId?: string;
  amountCents?: number;
  paymentMethodId?: string;
}

function isCurrentAttempt(attempt: StoredAttempt, { userId, organizationId, amountCents, paymentMethodId }: AttemptParams): boolean {
  const isPaidByAnother = !!attempt.organizationId && !!organizationId && attempt.organizationId !== organizationId;
  return (
    attempt.userId === userId &&
    !isPaidByAnother &&
    (amountCents === undefined || attempt.amountCents === amountCents) &&
    (paymentMethodId === undefined || attempt.paymentMethodId === paymentMethodId) &&
    Date.now() - attempt.createdAt < ATTEMPT_MAX_AGE_MS
  );
}

function toCents(amount: number): number {
  return Math.round(amount * 100);
}

/** sessionStorage access throws in some privacy modes; attempt-key persistence is best-effort and must never break the purchase flow. */
function safeSessionStorage<T>(operation: () => T): T | undefined {
  try {
    return operation();
  } catch {
    return undefined;
  }
}

function readStoredAttempt(input: AttemptParams): StoredAttempt | null {
  const stored = safeSessionStorage(() => JSON.parse(window.sessionStorage.getItem(ATTEMPT_STORAGE_KEY) ?? "null") as StoredAttempt | null);
  return stored && isCurrentAttempt(stored, input) ? stored : null;
}

function writeStoredAttempt(attempt: StoredAttempt): void {
  safeSessionStorage(() => window.sessionStorage.setItem(ATTEMPT_STORAGE_KEY, JSON.stringify(attempt)));
}

function clearStoredAttempt(): void {
  safeSessionStorage(() => window.sessionStorage.removeItem(ATTEMPT_STORAGE_KEY));
}

/** Two responses prove the attempt is dead: a 402 (the bank definitively declined, and Stripe replays that decline for the key's lifetime) and a 409 idempotency_key_mismatch (the key is permanently bound to different parameters). Retrying either with the same key could never succeed. Every other failure (timeout, 4xx/5xx, no response) leaves the outcome unknown and the key must survive. */
function isConcludedError(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("response" in error)) return false;

  const response = (error as { response?: { status?: number; data?: { code?: string } } }).response;

  return response?.status === 402 || (response?.status === 409 && response.data?.code === "idempotency_key_mismatch");
}
