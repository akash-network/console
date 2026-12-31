import { type EnqueueOptions, type Job, JOB_NAME } from "@src/core";

/** Points the deployment's domains at its new provider and queues itself again until each is settled. */
export class UpdateFailoverDns implements Job {
  static readonly [JOB_NAME] = "UpdateFailoverDns";
  readonly name = UpdateFailoverDns[JOB_NAME];
  readonly version = 1;

  constructor(public readonly data: { failoverId: string; walletId: number; organizationId: string; userId: string | null; dseq: string }) {}
}

export function updateFailoverDnsOptionsFor(failoverId: string) {
  return { singletonKey: `failoverDns.${failoverId}`, retryLimit: 5, retryBackoff: true, retryDelay: 10, retryDelayMax: 60 } satisfies EnqueueOptions;
}
