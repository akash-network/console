import { singleton } from "tsyringe";

import { JobQueueService } from "@src/core";
import { OrganizationMemberRepository } from "@src/organization/repositories/organization-member/organization-member.repository";
import type { UserOutput } from "@src/user/repositories/user/user.repository";
import { SyncStripeCustomerEmail } from "./sync-stripe-customer-email.handler";

/** Queues the Stripe write instead of making it, so it commits or rolls back with the change that made the address stale. */
@singleton()
export class CustomerEmailSyncService {
  constructor(
    private readonly organizationMemberRepository: OrganizationMemberRepository,
    private readonly jobQueueService: JobQueueService
  ) {}

  async scheduleForTeam(organizationId: string): Promise<void> {
    await this.jobQueueService.enqueue(new SyncStripeCustomerEmail({ organizationId }));
  }

  async scheduleForUser(user: Pick<UserOutput, "id" | "stripeCustomerId">): Promise<void> {
    if (user.stripeCustomerId) {
      await this.jobQueueService.enqueue(new SyncStripeCustomerEmail({ userId: user.id }));
    }

    await this.scheduleForTeamsOwnedBy(user.id);
  }

  /** Call it before deleting the user row, which cascades to the memberships it reads. */
  async scheduleForTeamsOwnedBy(userId: string): Promise<void> {
    const memberships = await this.organizationMemberRepository.findActiveMemberships(userId);
    const ownedTeams = memberships.filter(({ role, organization }) => role === "owner" && organization.type === "team");

    for (const { organization } of ownedTeams) {
      await this.scheduleForTeam(organization.id);
    }
  }
}
