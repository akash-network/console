import { addSeconds } from "date-fns";
import { singleton } from "tsyringe";

import { type JobHandler, type JobPayload, type JobPermissions, JobQueueService } from "@src/core";
import { FailoverDnsService } from "@src/failover/services/failover-dns/failover-dns.service";
import { UpdateFailoverDns, updateFailoverDnsOptionsFor } from "./update-failover-dns.job";

@singleton()
export class UpdateFailoverDnsHandler implements JobHandler<UpdateFailoverDns> {
  public readonly accepts = UpdateFailoverDns;

  /** One job per state per move, so the next try can be queued while this one runs. */
  public readonly policy = "stately";

  constructor(
    private readonly failoverDnsService: FailoverDnsService,
    private readonly jobQueueService: JobQueueService
  ) {}

  requiresPermission({ walletId, organizationId, dseq }: JobPayload<UpdateFailoverDns>): JobPermissions {
    return [
      { action: "sign", subject: "UserWallet", conditions: { id: walletId } },
      { action: "read", subject: "DeploymentSetting", conditions: { organizationId, dseq } }
    ];
  }

  async handle({ version: _version, ...data }: JobPayload<UpdateFailoverDns>): Promise<void> {
    const waitSeconds = await this.failoverDnsService.advance(data);
    if (waitSeconds === undefined) return;

    await this.jobQueueService.enqueue(new UpdateFailoverDns(data), {
      ...updateFailoverDnsOptionsFor(data.failoverId),
      startAfter: addSeconds(new Date(), waitSeconds)
    });
  }
}
