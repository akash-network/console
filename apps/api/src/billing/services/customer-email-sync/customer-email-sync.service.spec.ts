import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it } from "bun:test";

import type { JobQueueService } from "@src/core";
import type { Membership, OrganizationMemberRepository } from "@src/organization/repositories/organization-member/organization-member.repository";
import { CustomerEmailSyncService } from "./customer-email-sync.service";
import { SyncStripeCustomerEmail } from "./sync-stripe-customer-email.handler";

import { createOrganization } from "@test/seeders/organization.seeder";
import { createUser } from "@test/seeders/user.seeder";

describe(CustomerEmailSyncService.name, () => {
  describe("scheduleForTeam", () => {
    it("queues a sync naming the team", async () => {
      const { service, jobQueueService } = setup();

      await service.scheduleForTeam("org_1");

      expect(jobQueueService.enqueue.mock.calls).toEqual([[new SyncStripeCustomerEmail({ organizationId: "org_1" })]]);
    });
  });

  describe("scheduleForUser", () => {
    it("queues a sync of the user's own customer and of every team they own", async () => {
      const ownedTeam = createOrganization({ type: "team" });
      const { service, jobQueueService, organizationMemberRepository } = setup({ memberships: [{ role: "owner", organization: ownedTeam }] });
      const user = createUser({ stripeCustomerId: "cus_alice" });

      await service.scheduleForUser(user);

      expect(organizationMemberRepository.findActiveMemberships).toHaveBeenCalledWith(user.id);
      expect(jobQueueService.enqueue.mock.calls).toEqual([
        [new SyncStripeCustomerEmail({ userId: user.id })],
        [new SyncStripeCustomerEmail({ organizationId: ownedTeam.id })]
      ]);
    });

    it("queues only the owned teams of a user who has no customer of their own", async () => {
      const ownedTeam = createOrganization({ type: "team" });
      const { service, jobQueueService } = setup({ memberships: [{ role: "owner", organization: ownedTeam }] });

      await service.scheduleForUser(createUser({ stripeCustomerId: null }));

      expect(jobQueueService.enqueue.mock.calls).toEqual([[new SyncStripeCustomerEmail({ organizationId: ownedTeam.id })]]);
    });
  });

  describe("scheduleForTeamsOwnedBy", () => {
    it("queues a sync for each team the user owns, and none for a personal organization or a team they do not own", async () => {
      const firstOwnedTeam = createOrganization({ type: "team" });
      const secondOwnedTeam = createOrganization({ type: "team" });
      const { service, jobQueueService, organizationMemberRepository } = setup({
        memberships: [
          { role: "owner", organization: createOrganization({ type: "personal" }) },
          { role: "owner", organization: firstOwnedTeam },
          { role: "admin", organization: createOrganization({ type: "team" }) },
          { role: "billing", organization: createOrganization({ type: "team" }) },
          { role: "owner", organization: secondOwnedTeam }
        ]
      });

      await service.scheduleForTeamsOwnedBy("user_1");

      expect(organizationMemberRepository.findActiveMemberships).toHaveBeenCalledWith("user_1");
      expect(jobQueueService.enqueue.mock.calls).toEqual([
        [new SyncStripeCustomerEmail({ organizationId: firstOwnedTeam.id })],
        [new SyncStripeCustomerEmail({ organizationId: secondOwnedTeam.id })]
      ]);
    });

    it("queues nothing for a user who owns no team", async () => {
      const { service, jobQueueService } = setup();

      await service.scheduleForTeamsOwnedBy("user_1");

      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });
  });

  function setup(input: { memberships?: Membership[] } = {}) {
    const organizationMemberRepository = mock<OrganizationMemberRepository>();
    organizationMemberRepository.findActiveMemberships.mockResolvedValue(input.memberships ?? []);
    const jobQueueService = mock<JobQueueService>();
    const service = new CustomerEmailSyncService(organizationMemberRepository, jobQueueService);

    return { service, organizationMemberRepository, jobQueueService };
  }
});
