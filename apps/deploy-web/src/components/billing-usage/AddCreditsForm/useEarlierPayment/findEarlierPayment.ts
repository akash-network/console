import type { BillingTransaction, StripeService } from "@akashnetwork/http-sdk";

/** The API client sets no request timeout, and a read that never answers must not hold the next payment. */
const READ_TIMEOUT_MS = 5_000;

const TRANSACTIONS_LIMIT = 100;

/** The API records a payment within seconds of receiving it, but a slow request can still arrive later. */
export const RECORDING_GRACE_MS = 60_000;

const OUTCOME_BY_STATUS: Record<string, EarlierPaymentOutcome | undefined> = {
  succeeded: "paid",
  refunded: "refunded",
  failed: "not_charged",
  canceled: "not_charged",
  requires_action: "unfinished"
};

/** `unfinished` waits for the bank's authentication and resumes when paid again; `unknown` is an API that does not say which attempt a transaction came from. */
export type EarlierPaymentOutcome = "paid" | "refunded" | "not_charged" | "not_recorded" | "unfinished" | "pending" | "unknown";

export async function findEarlierPayment(
  stripe: Pick<StripeService, "getCustomerTransactions">,
  attempt: { key: string; sentAt: number }
): Promise<EarlierPaymentOutcome> {
  const readStartedAt = Date.now();
  const transactions = await readTransactions(stripe);
  if (!transactions) return "pending";

  const transaction = transactions.find(({ attemptKey }) => attemptKey === attempt.key);
  if (transaction?.mayStillCharge && attempt.sentAt !== 0) return "pending";
  if (transaction) return outcomeOf(transaction);
  if (transactions.some(({ attemptKey }) => attemptKey === undefined)) return "unknown";
  if (attempt.sentAt === 0) return "not_charged";
  return readStartedAt - attempt.sentAt < RECORDING_GRACE_MS ? "pending" : "not_recorded";
}

function outcomeOf({ status }: BillingTransaction): EarlierPaymentOutcome {
  return OUTCOME_BY_STATUS[status] ?? "pending";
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
