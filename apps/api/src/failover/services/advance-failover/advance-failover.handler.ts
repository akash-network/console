import { addSeconds } from "date-fns";
import { singleton } from "tsyringe";

import { type JobHandler, type JobPayload, type JobPermissions, JobQueueService } from "@src/core";
import { FailoverMoveService } from "@src/failover/services/failover-move/failover-move.service";
import { ADVANCE_FAILOVER_RETRY_OPTIONS, AdvanceFailover, advanceFailoverKeyFor } from "./advance-failover.job";

@singleton()
export class AdvanceFailoverHandler implements JobHandler<AdvanceFailover> {
  public readonly accepts = AdvanceFailover;

  /** One job per state per placement, so the step's own re-enqueue is accepted while it runs. */
  public readonly policy = "stately";

  /** Giving up on one placement closes the whole deployment, so no other placement of it may be leased at the same time. */
  public readonly groupConcurrency = 1;

  constructor(
    private readonly failoverMoveService: FailoverMoveService,
    private readonly jobQueueService: JobQueueService
  ) {}

  requiresPermission({ walletId, organizationId, dseq }: JobPayload<AdvanceFailover>): JobPermissions {
    return [
      { action: "sign", subject: "UserWallet", conditions: { id: walletId } },
      { action: "read", subject: "DeploymentSetting", conditions: { organizationId, dseq } }
    ];
  }

  async handle({ version: _version, ...data }: JobPayload<AdvanceFailover>): Promise<void> {
    const waitSeconds = await this.failoverMoveService.advance(data);
    if (waitSeconds === undefined) return;

    await this.jobQueueService.enqueue(new AdvanceFailover(data), {
      singletonKey: advanceFailoverKeyFor(data),
      startAfter: addSeconds(new Date(), waitSeconds),
      ...ADVANCE_FAILOVER_RETRY_OPTIONS
    });
  }
}
