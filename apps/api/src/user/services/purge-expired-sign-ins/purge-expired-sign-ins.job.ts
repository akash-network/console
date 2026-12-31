import { addHours } from "date-fns";

import { type EnqueueOptions, type Job, JOB_NAME } from "@src/core";

export const PURGE_EXPIRED_SIGN_INS_BATCH_SIZE = 1000;

export const PURGE_EXPIRED_SIGN_INS_INTERVAL_IN_HOURS = 24;

export const PURGE_EXPIRED_SIGN_INS_KEY = "purgeExpiredSignIns";

export class PurgeExpiredSignIns implements Job {
  static readonly [JOB_NAME] = "PurgeExpiredSignIns";
  readonly name = PurgeExpiredSignIns[JOB_NAME];
  readonly version = 1;
  readonly data: Record<string, never> = {};
}

const PURGE_EXPIRED_SIGN_INS_RETRY_OPTIONS = {
  retryLimit: 5,
  retryBackoff: true,
  retryDelay: 60,
  retryDelayMax: 60 * 60
} satisfies EnqueueOptions;

export function purgeExpiredSignInsOptionsFor(now: Date): EnqueueOptions {
  return {
    singletonKey: PURGE_EXPIRED_SIGN_INS_KEY,
    startAfter: addHours(now, PURGE_EXPIRED_SIGN_INS_INTERVAL_IN_HOURS).toISOString(),
    ...PURGE_EXPIRED_SIGN_INS_RETRY_OPTIONS
  };
}
