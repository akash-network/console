import { type Job, JOB_NAME } from "@src/core";

/** Uses every authorization at least once a day, so none lapses unused and a withdrawn one is noticed before a move needs it. */
export class RenewCloudflareAccess implements Job {
  static readonly [JOB_NAME] = "RenewCloudflareAccess";
  readonly name = RenewCloudflareAccess[JOB_NAME];
  readonly version = 1;
  readonly data: Record<string, never> = {};
}

export const RENEW_CLOUDFLARE_ACCESS_KEY = "renewCloudflareAccess";
