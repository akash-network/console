import { retryWithBackoff } from "@src/lib/retry-with-backoff/retry-with-backoff";
import { ChainContinuityError } from "@src/pipeline/chain-continuity-error";
import type { LoggerService } from "@src/providers/logging.provider";

const MAX_ATTEMPTS = 10;
const BASE_DELAY_MS = 1_000;
const MAX_DELAY_MS = 30_000;

/** A blip is a warning, but this many failures in a row (a statement or lock timeout that keeps recurring, a node that stays down) is an error alerting should see. */
export const ERROR_LOG_AFTER_FAILURES = 3;

export const INDEX_RESTORE_WAIT_LOG_INTERVAL_MS = 60_000;
const INDEX_RESTORE_WAIT_PAUSE_MS = 1_000;
const LOCK_NOT_AVAILABLE = "55P03";

/** How a writer tells that a lock it timed out on is held by a deferred-index restore, which can take far longer than the retry budget. */
export interface IndexRestoreWait {
  isRunning(): Promise<boolean>;
  onWait?(): void;
}

interface RetryTransientOptions {
  isStopped: () => boolean;
  logger: LoggerService;
  logContext: { event: string; height?: number };
  indexRestore?: IndexRestoreWait;
}

/**
 * Transient failures (RPC timeouts, connection drops, statement and lock timeouts) are retried with capped exponential backoff;
 * fatal pipeline errors and an in-progress shutdown propagate immediately. A lock timeout behind a running index restore is
 * waited out without spending the retry budget.
 */
export function retryTransient<T>(operation: () => Promise<T>, options: RetryTransientOptions): Promise<T> {
  const indexRestore = options.indexRestore;
  const attempt = indexRestore ? waitingOutIndexRestore(operation, indexRestore, options) : operation;

  return retryWithBackoff(attempt, {
    maxAttempts: MAX_ATTEMPTS,
    baseDelayMs: BASE_DELAY_MS,
    maxDelayMs: MAX_DELAY_MS,
    shouldRethrow: error => options.isStopped() || error instanceof ChainContinuityError,
    onRetry: (error, attemptNumber, delayMs) => {
      const entry = { ...options.logContext, attempt: attemptNumber, delayMs, error };
      if (attemptNumber >= ERROR_LOG_AFTER_FAILURES) {
        options.logger.error(entry);
      } else {
        options.logger.warn(entry);
      }
    }
  });
}

function waitingOutIndexRestore<T>(operation: () => Promise<T>, indexRestore: IndexRestoreWait, options: RetryTransientOptions): () => Promise<T> {
  let lastLoggedAt: number | null = null;

  return async () => {
    while (true) {
      try {
        return await operation();
      } catch (error) {
        if (options.isStopped() || !isLockNotAvailable(error) || !(await indexRestore.isRunning().catch(() => false))) {
          throw error;
        }
        indexRestore.onWait?.();
        if (lastLoggedAt === null || Date.now() - lastLoggedAt >= INDEX_RESTORE_WAIT_LOG_INTERVAL_MS) {
          lastLoggedAt = Date.now();
          options.logger.warn({ ...options.logContext, event: "WRITER_WAITING_FOR_INDEX_RESTORE", retryEvent: options.logContext.event });
        }
        await pause(INDEX_RESTORE_WAIT_PAUSE_MS);
      }
    }
  };
}

/** Drizzle wraps the driver's error, so the Postgres code sits on the cause. */
function isLockNotAvailable(error: unknown): boolean {
  const candidate = error as { code?: unknown; cause?: { code?: unknown } } | null;
  return candidate?.code === LOCK_NOT_AVAILABLE || candidate?.cause?.code === LOCK_NOT_AVAILABLE;
}

function pause(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms);
  });
}
