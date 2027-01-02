import { type Job, JOB_NAME } from "@src/core";

/** Looks every minute for deployments with failover on whose provider is gone. */
export class WatchFailovers implements Job {
  static readonly [JOB_NAME] = "WatchFailovers";
  readonly name = WatchFailovers[JOB_NAME];
  readonly version = 1;
  readonly data: Record<string, never> = {};
}

export const WATCH_FAILOVERS_KEY = "watchFailovers";
