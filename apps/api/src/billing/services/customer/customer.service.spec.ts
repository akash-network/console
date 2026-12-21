import { mock } from "@akashnetwork/dev-config/test/mock";
import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "bun:test";
import Stripe from "stripe";

import type { OrganizationOutput, OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import type { OrganizationMemberRepository } from "@src/organization/repositories/organization-member/organization-member.repository";
import type { UserOutput, UserRepository } from "@src/user/repositories/user/user.repository";
import { CustomerService } from "./customer.service";

import { createOrganization } from "@test/seeders/organization.seeder";
import { createUser } from "@test/seeders/user.seeder";

describe(CustomerService.name, () => {
  describe("getStripeCustomerId", () => {
    it("returns the existing customer id without creating one", async () => {
      const { service, stripe } = setup();
      const create = vi.spyOn(stripe.customers, "create");
      const user = mock<UserOutput>({ id: "user_1", stripeCustomerId: "cus_existing" });

      const result = await service.getStripeCustomerId({ user, stripeCustomerId: user.stripeCustomerId });

      expect(result).toBe("cus_existing");
      expect(create).not.toHaveBeenCalled();
    });

    it("creates and persists a Stripe customer when the user has none", async () => {
      const { service, stripe, userRepository } = setup();
      const user = mock<UserOutput>({ id: "user_1", stripeCustomerId: null, email: "alice@example.com", username: "alice" });
      vi.spyOn(stripe.customers, "create").mockResolvedValue(mock<Stripe.Response<Stripe.Customer>>({ id: "cus_new" }));
      userRepository.updateBy.mockResolvedValue(mock<UserOutput>({ stripeCustomerId: "cus_new" }) as never);

      const result = await service.getStripeCustomerId({ user, stripeCustomerId: user.stripeCustomerId });

      expect(stripe.customers.create).toHaveBeenCalledWith(
        { email: "alice@example.com", name: "alice", metadata: { userId: "user_1" } },
        { idempotencyKey: "create-customer:user_1" }
      );
      expect(userRepository.updateBy).toHaveBeenCalledWith({ id: "user_1", stripeCustomerId: null }, { stripeCustomerId: "cus_new" }, { returning: true });
      expect(result).toBe("cus_new");
    });

    it("returns the concurrently-persisted id when the update is a no-op", async () => {
      const { service, stripe, userRepository } = setup();
      const user = mock<UserOutput>({ id: "user_1", stripeCustomerId: null });
      vi.spyOn(stripe.customers, "create").mockResolvedValue(mock<Stripe.Response<Stripe.Customer>>({ id: "cus_new" }));
      userRepository.updateBy.mockResolvedValue(undefined);
      userRepository.findOneBy.mockResolvedValue(mock<UserOutput>({ id: "user_1", stripeCustomerId: "cus_concurrent" }));

      const result = await service.getStripeCustomerId({ user, stripeCustomerId: user.stripeCustomerId });

      expect(userRepository.findOneBy).toHaveBeenCalledWith({ id: "user_1" });
      expect(result).toBe("cus_concurrent");
    });

    it("throws when the concurrently-created customer id cannot be reloaded", async () => {
      const { service, stripe, userRepository } = setup();
      const user = mock<UserOutput>({ id: "user_1", stripeCustomerId: null });
      vi.spyOn(stripe.customers, "create").mockResolvedValue(mock<Stripe.Response<Stripe.Customer>>({ id: "cus_new" }));
      userRepository.updateBy.mockResolvedValue(undefined);
      userRepository.findOneBy.mockResolvedValue(mock<UserOutput>({ id: "user_1", stripeCustomerId: null }));

      await expect(service.getStripeCustomerId({ user, stripeCustomerId: user.stripeCustomerId })).rejects.toMatchObject({ status: 500 });
    });

    describe("when a team organization pays", () => {
      it("returns the team's customer id without creating one", async () => {
        const { service, stripe } = setup();
        const create = vi.spyOn(stripe.customers, "create");
        const team = createOrganization({ stripeCustomerId: "cus_team" });

        const result = await service.getStripeCustomerId({ user: createUser(), team, organizationId: team.id, stripeCustomerId: team.stripeCustomerId });

        expect(result).toBe("cus_team");
        expect(create).not.toHaveBeenCalled();
      });

      it("creates the team's customer from the organization id alone, names it, and stores it on the organization, not on the member", async () => {
        const { service, stripe, userRepository, organizationRepository } = setup({ owners: [] });
        const user = createUser({ id: "user_1", email: "alice@example.com", stripeCustomerId: "cus_alice" });
        const team = createOrganization({ id: "org_1", name: "Acme", stripeCustomerId: null });
        vi.spyOn(stripe.customers, "create").mockResolvedValue(mock<Stripe.Response<Stripe.Customer>>({ id: "cus_new" }));
        vi.spyOn(stripe.customers, "update").mockResolvedValue(mock<Stripe.Response<Stripe.Customer>>({ id: "cus_new" }));
        organizationRepository.updateBy.mockResolvedValue(mock<OrganizationOutput>({ stripeCustomerId: "cus_new" }) as never);

        const result = await service.getStripeCustomerId({ user, team, organizationId: team.id, stripeCustomerId: null });

        expect(stripe.customers.create).toHaveBeenCalledWith(
          { metadata: { organizationId: "org_1" } },
          { idempotencyKey: "create-organization-customer:org_1" }
        );
        expect(stripe.customers.update).toHaveBeenCalledWith("cus_new", { name: "Acme", email: undefined });
        expect(organizationRepository.updateBy).toHaveBeenCalledWith(
          { id: "org_1", stripeCustomerId: null },
          { stripeCustomerId: "cus_new" },
          { returning: true }
        );
        expect(userRepository.updateBy).not.toHaveBeenCalled();
        expect(result).toBe("cus_new");
      });

      it("gives the team's customer the email of its longest-standing owner who has one, not of the member setting up payments", async () => {
        const owners = [createUser({ email: null }), createUser({ email: "first-owner@example.com" }), createUser({ email: "later-owner@example.com" })];
        const { service, stripe, organizationRepository, organizationMemberRepository } = setup({ owners });
        const team = createOrganization({ id: "org_1", name: "Acme", stripeCustomerId: null });
        vi.spyOn(stripe.customers, "create").mockResolvedValue(mock<Stripe.Response<Stripe.Customer>>({ id: "cus_new" }));
        const update = vi.spyOn(stripe.customers, "update").mockResolvedValue(mock<Stripe.Response<Stripe.Customer>>({ id: "cus_new" }));
        organizationRepository.updateBy.mockResolvedValue(mock<OrganizationOutput>({ stripeCustomerId: "cus_new" }) as never);

        await service.getStripeCustomerId({ user: createUser({ email: "billing-member@example.com" }), team, organizationId: team.id, stripeCustomerId: null });

        expect(organizationMemberRepository.findOwners).toHaveBeenCalledWith("org_1");
        expect(update).toHaveBeenCalledWith("cus_new", { name: "Acme", email: "first-owner@example.com" });
      });

      it("returns the customer another member stored concurrently", async () => {
        const { service, stripe, organizationRepository } = setup();
        const team = createOrganization({ id: "org_1", stripeCustomerId: null });
        vi.spyOn(stripe.customers, "create").mockResolvedValue(mock<Stripe.Response<Stripe.Customer>>({ id: "cus_new" }));
        vi.spyOn(stripe.customers, "update").mockResolvedValue(mock<Stripe.Response<Stripe.Customer>>({ id: "cus_new" }));
        organizationRepository.updateBy.mockResolvedValue(undefined);
        organizationRepository.findById.mockResolvedValue(createOrganization({ id: "org_1", stripeCustomerId: "cus_concurrent" }));

        const result = await service.getStripeCustomerId({ user: createUser(), team, organizationId: team.id, stripeCustomerId: null });

        expect(organizationRepository.findById).toHaveBeenCalledWith("org_1");
        expect(result).toBe("cus_concurrent");
      });

      it("stores nothing when naming the new customer fails, so a retry repeats the same keyed create", async () => {
        const { service, stripe, organizationRepository } = setup();
        const team = createOrganization({ id: "org_1", stripeCustomerId: null });
        vi.spyOn(stripe.customers, "create").mockResolvedValue(mock<Stripe.Response<Stripe.Customer>>({ id: "cus_new" }));
        vi.spyOn(stripe.customers, "update").mockRejectedValue(new Error("stripe unavailable"));

        await expect(service.getStripeCustomerId({ user: createUser(), team, organizationId: team.id, stripeCustomerId: null })).rejects.toThrow(
          "stripe unavailable"
        );
        expect(organizationRepository.updateBy).not.toHaveBeenCalled();
      });

      it("reads the stored customer when Stripe refuses a key another member already used", async () => {
        const { service, stripe, organizationRepository } = setup();
        const team = createOrganization({ id: "org_1", stripeCustomerId: null });
        vi.spyOn(stripe.customers, "create").mockRejectedValue(
          new Stripe.errors.StripeIdempotencyError({
            type: "idempotency_error",
            message: "Keys for idempotent requests can only be used with the same parameters"
          } as Stripe.StripeRawError)
        );
        organizationRepository.findById.mockResolvedValue(createOrganization({ id: "org_1", stripeCustomerId: "cus_first" }));
        const update = vi.spyOn(stripe.customers, "update");

        const result = await service.getStripeCustomerId({ user: createUser(), team, organizationId: team.id, stripeCustomerId: null });

        expect(organizationRepository.updateBy).not.toHaveBeenCalled();
        expect(update).not.toHaveBeenCalled();
        expect(result).toBe("cus_first");
      });

      it("answers a retryable 409 when the member who won the key has not stored the customer yet", async () => {
        const { service, stripe, organizationRepository } = setup();
        const team = createOrganization({ id: "org_1", stripeCustomerId: null });
        vi.spyOn(stripe.customers, "create").mockRejectedValue(
          new Stripe.errors.StripeIdempotencyError({ type: "idempotency_error", message: "A request with this key is in progress" } as Stripe.StripeRawError)
        );
        organizationRepository.findById.mockResolvedValue(team);

        await expect(service.getStripeCustomerId({ user: createUser(), team, organizationId: team.id, stripeCustomerId: null })).rejects.toMatchObject({
          status: 409,
          errorCode: "organization_payments_setup_in_progress"
        });
      });

      it("lets any other Stripe failure through", async () => {
        const { service, stripe, organizationRepository } = setup();
        const team = createOrganization({ stripeCustomerId: null });
        vi.spyOn(stripe.customers, "create").mockRejectedValue(new Error("stripe unavailable"));

        await expect(service.getStripeCustomerId({ user: createUser(), team, organizationId: team.id, stripeCustomerId: null })).rejects.toThrow(
          "stripe unavailable"
        );
        expect(organizationRepository.findById).not.toHaveBeenCalled();
      });

      it("throws when the concurrently stored customer cannot be reloaded", async () => {
        const { service, stripe, organizationRepository } = setup();
        const team = createOrganization({ stripeCustomerId: null });
        vi.spyOn(stripe.customers, "create").mockResolvedValue(mock<Stripe.Response<Stripe.Customer>>({ id: "cus_new" }));
        vi.spyOn(stripe.customers, "update").mockResolvedValue(mock<Stripe.Response<Stripe.Customer>>({ id: "cus_new" }));
        organizationRepository.updateBy.mockResolvedValue(undefined);
        organizationRepository.findById.mockResolvedValue(undefined);

        await expect(service.getStripeCustomerId({ user: createUser(), team, organizationId: team.id, stripeCustomerId: null })).rejects.toMatchObject({
          status: 500
        });
      });
    });
  });

  describe("syncUserEmail", () => {
    it("gives the user's customer the user's email", async () => {
      const { service, stripe, userRepository } = setup();
      const update = vi.spyOn(stripe.customers, "update").mockResolvedValue(mock<Stripe.Response<Stripe.Customer>>());
      userRepository.findById.mockResolvedValue(createUser({ id: "user_1", email: "alice@example.com", stripeCustomerId: "cus_alice" }));

      await service.syncUserEmail("user_1");

      expect(userRepository.findById).toHaveBeenCalledWith("user_1");
      expect(update).toHaveBeenCalledWith("cus_alice", { email: "alice@example.com" });
    });

    it.each([
      ["has no customer", createUser({ email: "alice@example.com", stripeCustomerId: null })],
      ["has no email", createUser({ email: null, stripeCustomerId: "cus_alice" })],
      ["is gone", undefined]
    ])("writes nothing to Stripe when the user %s", async (_case, user) => {
      const { service, stripe, userRepository } = setup();
      const update = vi.spyOn(stripe.customers, "update");
      userRepository.findById.mockResolvedValue(user);

      await service.syncUserEmail("user_1");

      expect(update).not.toHaveBeenCalled();
    });
  });

  describe("syncTeamEmail", () => {
    it("gives the team's customer the email of its longest-standing owner who has one", async () => {
      const owners = [createUser({ email: null }), createUser({ email: "first-owner@example.com" }), createUser({ email: "later-owner@example.com" })];
      const { service, stripe, organizationRepository, organizationMemberRepository } = setup({ owners });
      const update = vi.spyOn(stripe.customers, "update").mockResolvedValue(mock<Stripe.Response<Stripe.Customer>>());
      organizationRepository.findById.mockResolvedValue(createOrganization({ id: "org_1", stripeCustomerId: "cus_team" }));

      await service.syncTeamEmail("org_1");

      expect(organizationRepository.findById).toHaveBeenCalledWith("org_1");
      expect(organizationMemberRepository.findOwners).toHaveBeenCalledWith("org_1");
      expect(update).toHaveBeenCalledWith("cus_team", { email: "first-owner@example.com" });
    });

    it.each([
      ["has no customer", createOrganization({ stripeCustomerId: null }), [createUser({ email: "owner@example.com" })]],
      ["is gone", undefined, [createUser({ email: "owner@example.com" })]],
      ["has no owner with an email", createOrganization({ stripeCustomerId: "cus_team" }), [createUser({ email: null })]]
    ])("writes nothing to Stripe when the team %s", async (_case, team, owners) => {
      const { service, stripe, organizationRepository } = setup({ owners });
      const update = vi.spyOn(stripe.customers, "update");
      organizationRepository.findById.mockResolvedValue(team);

      await service.syncTeamEmail("org_1");

      expect(update).not.toHaveBeenCalled();
    });

    it("reads no owners of a team without a customer", async () => {
      const { service, organizationRepository, organizationMemberRepository } = setup();
      organizationRepository.findById.mockResolvedValue(createOrganization({ stripeCustomerId: null }));

      await service.syncTeamEmail("org_1");

      expect(organizationMemberRepository.findOwners).not.toHaveBeenCalled();
    });
  });

  describe("findEmailOfCustomer", () => {
    it("finds the email of the longest-standing owner of the team the customer belongs to", async () => {
      const { service, userRepository, organizationRepository, organizationMemberRepository } = setup({
        owners: [createUser({ email: "owner@example.com" })]
      });
      organizationRepository.findOneBy.mockResolvedValue(createOrganization({ id: "org_1", stripeCustomerId: "cus_team" }));

      await expect(service.findEmailOfCustomer("cus_team")).resolves.toBe("owner@example.com");
      expect(organizationRepository.findOneBy).toHaveBeenCalledWith({ stripeCustomerId: "cus_team", type: "team" });
      expect(organizationMemberRepository.findOwners).toHaveBeenCalledWith("org_1");
      expect(userRepository.findOneBy).not.toHaveBeenCalled();
    });

    it("finds no email for a team customer none of whose owners has one, without falling back to a user", async () => {
      const { service, userRepository, organizationRepository } = setup({ owners: [createUser({ email: null })] });
      organizationRepository.findOneBy.mockResolvedValue(createOrganization({ stripeCustomerId: "cus_team" }));
      userRepository.findOneBy.mockResolvedValue(createUser({ email: "someone-else@example.com" }));

      await expect(service.findEmailOfCustomer("cus_team")).resolves.toBeUndefined();
    });

    it("finds the email of the user the customer belongs to when no team holds it", async () => {
      const { service, userRepository, organizationRepository } = setup();
      organizationRepository.findOneBy.mockResolvedValue(undefined);
      userRepository.findOneBy.mockResolvedValue(createUser({ email: "alice@example.com", stripeCustomerId: "cus_alice" }));

      await expect(service.findEmailOfCustomer("cus_alice")).resolves.toBe("alice@example.com");
      expect(userRepository.findOneBy).toHaveBeenCalledWith({ stripeCustomerId: "cus_alice" });
    });

    it.each([
      ["a user without an email holds it", createUser({ email: null })],
      ["nobody holds it", undefined]
    ])("finds no email when %s", async (_case, user) => {
      const { service, userRepository, organizationRepository } = setup();
      organizationRepository.findOneBy.mockResolvedValue(undefined);
      userRepository.findOneBy.mockResolvedValue(user);

      await expect(service.findEmailOfCustomer("cus_unknown")).resolves.toBeUndefined();
    });
  });

  describe("setEmail", () => {
    it("sets the email of the Stripe customer", async () => {
      const { service, stripe } = setup();
      const update = vi.spyOn(stripe.customers, "update").mockResolvedValue(mock<Stripe.Response<Stripe.Customer>>());

      await service.setEmail("cus_1", "alice@example.com");

      expect(update).toHaveBeenCalledWith("cus_1", { email: "alice@example.com" });
    });

    it("treats a customer Stripe no longer has as having nothing to set", async () => {
      const { service, stripe } = setup();
      vi.spyOn(stripe.customers, "update").mockRejectedValue(
        new Stripe.errors.StripeInvalidRequestError({ type: "invalid_request_error", code: "resource_missing", message: "No such customer: 'cus_1'" })
      );

      await expect(service.setEmail("cus_1", "alice@example.com")).resolves.toBeUndefined();
    });

    it("rethrows any other failure", async () => {
      const { service, stripe } = setup();
      const outage = new Stripe.errors.StripeAPIError({ type: "api_error", message: "Stripe is down" });
      vi.spyOn(stripe.customers, "update").mockRejectedValue(outage);

      await expect(service.setEmail("cus_1", "alice@example.com")).rejects.toBe(outage);
    });
  });

  describe("deleteCustomer", () => {
    it("deletes the Stripe customer", async () => {
      const { service, stripe } = setup();
      const del = vi.spyOn(stripe.customers, "del").mockResolvedValue(mock<Stripe.Response<Stripe.DeletedCustomer>>({ id: "cus_1", deleted: true }));

      await service.deleteCustomer("cus_1");

      expect(del).toHaveBeenCalledWith("cus_1");
    });

    it("treats a customer Stripe no longer has as deleted", async () => {
      const { service, stripe } = setup();
      vi.spyOn(stripe.customers, "del").mockRejectedValue(
        new Stripe.errors.StripeInvalidRequestError({ type: "invalid_request_error", code: "resource_missing", message: "No such customer: 'cus_1'" })
      );

      await expect(service.deleteCustomer("cus_1")).resolves.toBeUndefined();
    });

    it("rethrows any other failure", async () => {
      const { service, stripe } = setup();
      const outage = new Stripe.errors.StripeAPIError({ type: "api_error", message: "Stripe is down" });
      vi.spyOn(stripe.customers, "del").mockRejectedValue(outage);

      await expect(service.deleteCustomer("cus_1")).rejects.toBe(outage);
    });

    it("rethrows an invalid request that is not a missing customer", async () => {
      const { service, stripe } = setup();
      const invalid = new Stripe.errors.StripeInvalidRequestError({ type: "invalid_request_error", code: "parameter_invalid_empty", message: "Invalid id" });
      vi.spyOn(stripe.customers, "del").mockRejectedValue(invalid);

      await expect(service.deleteCustomer("cus_1")).rejects.toBe(invalid);
    });
  });

  describe("detachPaymentMethods", () => {
    it("detaches every payment method of the customer, page after page, and keeps the customer", async () => {
      const { service, stripe } = setup();
      const list = vi
        .spyOn(stripe.paymentMethods, "list")
        .mockResolvedValueOnce(paymentMethodPage(["pm_1", "pm_2"], { hasMore: true }))
        .mockResolvedValueOnce(paymentMethodPage(["pm_3"], { hasMore: false }));
      const detach = vi.spyOn(stripe.paymentMethods, "detach").mockResolvedValue(mock<Stripe.Response<Stripe.PaymentMethod>>());
      const del = vi.spyOn(stripe.customers, "del");

      await service.detachPaymentMethods("cus_1");

      expect(list).toHaveBeenCalledTimes(2);
      expect(list).toHaveBeenCalledWith({ customer: "cus_1", limit: 100 });
      expect(detach.mock.calls).toEqual([["pm_1"], ["pm_2"], ["pm_3"]]);
      expect(del).not.toHaveBeenCalled();
    });

    it("treats a customer Stripe no longer has as having nothing to detach", async () => {
      const { service, stripe } = setup();
      vi.spyOn(stripe.paymentMethods, "list").mockRejectedValue(missingResourceError());
      const detach = vi.spyOn(stripe.paymentMethods, "detach");

      await expect(service.detachPaymentMethods("cus_1")).resolves.toBeUndefined();
      expect(detach).not.toHaveBeenCalled();
    });

    it("goes on past a payment method that is already gone", async () => {
      const { service, stripe } = setup();
      vi.spyOn(stripe.paymentMethods, "list").mockResolvedValue(paymentMethodPage(["pm_1", "pm_2"], { hasMore: false }));
      const detach = vi
        .spyOn(stripe.paymentMethods, "detach")
        .mockRejectedValueOnce(missingResourceError())
        .mockResolvedValue(mock<Stripe.Response<Stripe.PaymentMethod>>());

      await service.detachPaymentMethods("cus_1");

      expect(detach.mock.calls).toEqual([["pm_1"], ["pm_2"]]);
    });

    it("rethrows any other failure to list or detach", async () => {
      const { service, stripe } = setup();
      const outage = new Stripe.errors.StripeAPIError({ type: "api_error", message: "Stripe is down" });
      const listSpy = vi.spyOn(stripe.paymentMethods, "list").mockRejectedValueOnce(outage);

      await expect(service.detachPaymentMethods("cus_1")).rejects.toBe(outage);

      listSpy.mockResolvedValue(paymentMethodPage(["pm_1"], { hasMore: false }));
      vi.spyOn(stripe.paymentMethods, "detach").mockRejectedValue(outage);

      await expect(service.detachPaymentMethods("cus_1")).rejects.toBe(outage);
    });

    function paymentMethodPage(ids: string[], { hasMore }: { hasMore: boolean }) {
      return mock<Stripe.Response<Stripe.ApiList<Stripe.PaymentMethod>>>({
        data: ids.map(id => mock<Stripe.PaymentMethod>({ id })),
        has_more: hasMore
      });
    }

    function missingResourceError() {
      return new Stripe.errors.StripeInvalidRequestError({ type: "invalid_request_error", code: "resource_missing", message: "No such resource" });
    }
  });

  function setup(input: { owners?: UserOutput[] } = {}) {
    const userRepository = mock<UserRepository>();
    const stripe = new Stripe(`sk_test_${faker.string.alphanumeric(32)}`, { apiVersion: "2025-10-29.clover", httpClient: Stripe.createFetchHttpClient() });
    const organizationRepository = mock<OrganizationRepository>();
    const organizationMemberRepository = mock<OrganizationMemberRepository>({ findOwners: vi.fn().mockResolvedValue(input.owners ?? []) });
    const service = new CustomerService(stripe, userRepository, organizationRepository, organizationMemberRepository);
    return { service, stripe, userRepository, organizationRepository, organizationMemberRepository };
  }
});
