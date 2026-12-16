import { type EnqueueOptions, type Job, JOB_NAME } from "@src/core/services/job-queue/job-queue.service";

/** Long enough that a customer still working through their bank's challenge is never cut off. */
const ABANDONED_AUTHENTICATION_CANCEL_DELAY_SECONDS = 60 * 60;

export class CancelAbandonedAuthentication implements Job {
  static readonly [JOB_NAME] = "CancelAbandonedAuthentication";
  readonly name = CancelAbandonedAuthentication[JOB_NAME];
  readonly version = 1;

  constructor(public readonly data: { transactionId: string }) {}
}

export function cancelAbandonedAuthenticationKeyFor(transactionId: string): string {
  return `cancelAbandonedAuthentication.${transactionId}`;
}

export function cancelAbandonedAuthenticationOptionsFor(transactionId: string): EnqueueOptions {
  return { singletonKey: cancelAbandonedAuthenticationKeyFor(transactionId), startAfter: ABANDONED_AUTHENTICATION_CANCEL_DELAY_SECONDS };
}
