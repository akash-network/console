export const SIGNED_TRANSACTION_AUDIT_INTERVAL_MS = 10 * 60 * 1000;

/** A mark on the clock rather than a delay from now, so every replica names the same next run. */
export function nextSignedTransactionAuditAt(now: Date): Date {
  return new Date((Math.floor(now.getTime() / SIGNED_TRANSACTION_AUDIT_INTERVAL_MS) + 1) * SIGNED_TRANSACTION_AUDIT_INTERVAL_MS);
}
