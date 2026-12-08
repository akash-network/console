import { singleton } from "tsyringe";

import { CustomerService } from "@src/billing/services/customer/customer.service";
import { type Job, JOB_NAME, type JobHandler, type JobPayload, type JobPermissions } from "@src/core";

/** Names whose customer to sync instead of the address, so the queue keeps no email and a retry sends the one current by then. */
export class SyncStripeCustomerEmail implements Job {
  static readonly [JOB_NAME] = "SyncStripeCustomerEmail";
  readonly name = SyncStripeCustomerEmail[JOB_NAME];
  readonly version = 1;

  constructor(public readonly data: { userId: string } | { organizationId: string }) {}

  get group(): string {
    return "organizationId" in this.data ? this.data.organizationId : this.data.userId;
  }
}

@singleton()
export class SyncStripeCustomerEmailHandler implements JobHandler<SyncStripeCustomerEmail> {
  public readonly accepts = SyncStripeCustomerEmail;

  /** Two syncs of one customer running at once could let the older read of its owners write last. */
  public readonly groupConcurrency = 1;

  constructor(private readonly customerService: CustomerService) {}

  requiresPermission(): JobPermissions {
    return [];
  }

  async handle(payload: JobPayload<SyncStripeCustomerEmail>): Promise<void> {
    if ("organizationId" in payload) {
      await this.customerService.syncTeamEmail(payload.organizationId);
    } else {
      await this.customerService.syncUserEmail(payload.userId);
    }
  }
}
