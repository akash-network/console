import { type Job, JOB_NAME } from "@src/core";

/** Compares what managed wallets did on chain since the last run with what the signer recorded signing. */
export class AuditSignedTransactions implements Job {
  static readonly [JOB_NAME] = "AuditSignedTransactions";
  readonly name = AuditSignedTransactions[JOB_NAME];
  readonly version = 1;

  constructor(public readonly data: { runAt: string }) {}
}

export function auditSignedTransactionsKeyFor(network: string, runAt: string): string {
  return `auditSignedTransactions.${network}.${runAt}`;
}
