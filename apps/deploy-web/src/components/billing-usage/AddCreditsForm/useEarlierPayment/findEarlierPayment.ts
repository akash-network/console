import type { BillingTransaction, StripeService } from "@akashnetwork/http-sdk";

/** The API client sets no request timeout, and a read that never answers must not hold the next payment. */
const READ_TIMEOUT_MS = 5_000;

const TRANSACTIONS_LIMIT = 100;

/** The API records a payment within seconds of receiving it, so one still missing by then never reached it. */
export const RECORDING_GRACE_MS = 60_000;

const PAID_STATUSES = new Set(["succeeded", "refunded"]);

const NOT_CHARGED_STATUSES = new Set(["failed", "canceled"]);

/** `unfinished` waits for the bank's authentication and resumes when paid again; `unknown` is an API that does not say which attempt a transaction came from. */
export type EarlierPaymentOutcome = "paid" | "not_charged" | "unfinished" | "pending" | "unknown";

export async function findEarlierPayment(
  stripe: Pick<StripeService, "getCustomerTransactions">,
  attempt: { key: string; sentAt: number }
): Promise<EarlierPaymentOutcome> {
  const readStartedAt = Date.now();
  const transactions = await readTransactions(stripe);
  if (!transactions) return "pending";

  const transaction = transactions.find(({ attemptKey }) => attemptKey === attempt.key);
  if (transaction) return outcomeOf(transaction);
  if (transactions.some(({ attemptKey }) => attemptKey === undefined)) return "unknown";
  return readStartedAt - attempt.sentAt < RECORDING_GRACE_MS ? "pending" : "not_charged";
}

function outcomeOf({ status }: BillingTransaction): EarlierPaymentOutcome {
  if (PAID_STATUSES.has(status)) return "paid";
  if (status === "requires_action") return "unfinished";
  return NOT_CHARGED_STATUSES.has(status) ? "not_charged" : "pending";
}

async function readTransactions(stripe: Pick<StripeService, "getCustomerTransactions">): Promise<BillingTransaction[] | undefined> {
  let readTimeout: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<undefined>(resolve => {
    readTimeout = setTimeout(() => resolve(undefined), READ_TIMEOUT_MS);
  });

  try {
    const response = await Promise.race([stripe.getCustomerTransactions({ limit: TRANSACTIONS_LIMIT }), timedOut]);
    return response?.transactions;
  } catch {
    return undefined;
  } finally {
    clearTimeout(readTimeout);
  }
}
