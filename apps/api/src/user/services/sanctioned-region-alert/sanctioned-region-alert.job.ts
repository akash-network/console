import { type EnqueueOptions, type Job, JOB_NAME } from "@src/core";
import type { SanctionedRegionAccess } from "@src/user/model-schemas/account-status-event/account-status-event.schema";

export type SanctionedRegionAccessOutcome = "suspended" | "reported";

export class AlertSanctionedRegionAccess implements Job {
  static readonly [JOB_NAME] = "AlertSanctionedRegionAccess";
  readonly name = AlertSanctionedRegionAccess[JOB_NAME];
  readonly version = 1;

  constructor(
    public readonly data: {
      userId: string;
      access: SanctionedRegionAccess;
      outcome: SanctionedRegionAccessOutcome;
      detectedAt: string;
    }
  ) {}
}

export function alertSanctionedRegionAccessKeyFor(userId: string): string {
  return `alertSanctionedRegionAccess.${userId}`;
}

/** Holds back repeat alerts of a reported account for a day, since every sign-in and checkout from the region would raise one. */
export const REPORTED_SANCTIONED_REGION_ALERT_THROTTLE_SECONDS = 24 * 60 * 60;

export const ALERT_SANCTIONED_REGION_ACCESS_RETRY_OPTIONS = {
  retryLimit: 5,
  retryBackoff: true,
  retryDelay: 30
} satisfies EnqueueOptions;
