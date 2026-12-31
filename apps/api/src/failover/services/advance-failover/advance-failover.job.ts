import { type EnqueueOptions, type Job, JOB_NAME } from "@src/core";

/** Takes one failover one step further and queues itself again until the move is finished. */
export class AdvanceFailover implements Job {
  static readonly [JOB_NAME] = "AdvanceFailover";
  readonly name = AdvanceFailover[JOB_NAME];
  readonly version = 1;

  constructor(
    public readonly data: {
      failoverId: string;
      walletId: number;
      organizationId: string;
      /** The member the deployment is filed under, whose definition the new provider is sent. */
      userId: string;
      owner: string;
      dseq: string;
      gseq: number;
    }
  ) {}

  get group(): string {
    return `${this.data.owner}.${this.data.dseq}`;
  }
}

/** Named by the owner's address and dseq first, so the stale-deployment cleanup can tell which deployments are between providers. */
export function advanceFailoverKeyFor({ owner, dseq, gseq }: { owner: string; dseq: string; gseq: number }): string {
  return `failover.${owner}.${dseq}.${gseq}`;
}

/** Retries cover a failed chain or provider read; the waits are re-enqueues, and the watch queues a move again once its retries run out. */
export const ADVANCE_FAILOVER_RETRY_OPTIONS = {
  retryLimit: 5,
  retryBackoff: true,
  retryDelay: 10,
  retryDelayMax: 60
} satisfies EnqueueOptions;
