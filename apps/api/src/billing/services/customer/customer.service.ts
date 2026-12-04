import assert from "http-assert";
import Stripe from "stripe";
import { inject, singleton } from "tsyringe";

import { STRIPE_CLIENT } from "@src/billing/providers/stripe-client.provider";
import type { Payer } from "@src/billing/services/payer/payer";
import { type OrganizationOutput, OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import { OrganizationMemberRepository } from "@src/organization/repositories/organization-member/organization-member.repository";
import { type UserOutput, UserRepository } from "@src/user/repositories/user/user.repository";

export const ORGANIZATION_PAYMENTS_SETUP_IN_PROGRESS_ERROR_CODE = "organization_payments_setup_in_progress";

const MAX_STRIPE_PAGE_SIZE = 100;

@singleton()
export class CustomerService {
  constructor(
    @inject(STRIPE_CLIENT) private readonly stripe: Stripe,
    private readonly userRepository: UserRepository,
    private readonly organizationRepository: OrganizationRepository,
    private readonly organizationMemberRepository: OrganizationMemberRepository
  ) {}

  async getStripeCustomerId(payer: Payer): Promise<string> {
    if (payer.stripeCustomerId) {
      return payer.stripeCustomerId;
    }

    return payer.team ? await this.#createTeamCustomer(payer.team) : await this.#createUserCustomer(payer.user);
  }

  async #createUserCustomer(user: UserOutput): Promise<string> {
    // Stripe idempotency keyed on the user id so concurrent provisioning (eager registration +
    // lazy billing paths) can never create duplicate/orphaned customers before the DB update wins.
    const customer = await this.stripe.customers.create(
      {
        email: user.email ?? undefined,
        name: user.username ?? undefined,
        metadata: {
          userId: user.id
        }
      },
      { idempotencyKey: `create-customer:${user.id}` }
    );

    const updated = await this.userRepository.updateBy({ id: user.id, stripeCustomerId: null }, { stripeCustomerId: customer.id }, { returning: true });

    if (updated) {
      return updated.stripeCustomerId!;
    }

    // Concurrent creation detected: fetch and return the persisted customer ID
    const reloaded = await this.userRepository.findOneBy({ id: user.id });
    assert(reloaded?.stripeCustomerId, 500, "Failed to retrieve stripeCustomerId");
    return reloaded.stripeCustomerId;
  }

  /** Keyed on the organization like the user customer is on the user, so members setting up payments at once share one customer. */
  async #createTeamCustomer(team: OrganizationOutput): Promise<string> {
    const customer = await this.#createCustomerOnce(team);

    if (!customer) {
      return await this.#customerIdStoredByAnotherMember(team);
    }

    await this.stripe.customers.update(customer.id, { name: team.name, email: await this.#findEmailOfLongestStandingOwner(team.id) });

    const updated = await this.organizationRepository.updateBy({ id: team.id, stripeCustomerId: null }, { stripeCustomerId: customer.id }, { returning: true });

    if (updated?.stripeCustomerId) {
      return updated.stripeCustomerId;
    }

    return await this.#reloadTeamCustomerId(team);
  }

  /** Stripe refuses a key reused with other parameters, so the keyed create carries nothing a rename could change. */
  async #createCustomerOnce(team: OrganizationOutput): Promise<Stripe.Customer | undefined> {
    try {
      return await this.stripe.customers.create({ metadata: { organizationId: team.id } }, { idempotencyKey: `create-organization-customer:${team.id}` });
    } catch (error) {
      if (error instanceof Stripe.errors.StripeIdempotencyError) return undefined;
      throw error;
    }
  }

  /** Stripe also refuses a key while the first request with it is still running, before the winner has stored the customer. */
  async #customerIdStoredByAnotherMember(team: OrganizationOutput): Promise<string> {
    const reloaded = await this.organizationRepository.findById(team.id);
    assert(reloaded?.stripeCustomerId, 409, "Payments are being set up for this organization, please retry", {
      errorCode: ORGANIZATION_PAYMENTS_SETUP_IN_PROGRESS_ERROR_CODE
    });
    return reloaded.stripeCustomerId;
  }

  async #reloadTeamCustomerId(team: OrganizationOutput): Promise<string> {
    const reloaded = await this.organizationRepository.findById(team.id);
    assert(reloaded?.stripeCustomerId, 500, "Failed to retrieve stripeCustomerId");
    return reloaded.stripeCustomerId;
  }

  async syncUserEmail(userId: string): Promise<void> {
    const user = await this.userRepository.findById(userId);

    if (user?.stripeCustomerId && user.email) {
      await this.setEmail(user.stripeCustomerId, user.email);
    }
  }

  /** Reads the owners when it runs, so whoever queued it need not know who owns the team by then. */
  async syncTeamEmail(organizationId: string): Promise<void> {
    const team = await this.organizationRepository.findById(organizationId);

    if (!team?.stripeCustomerId) return;

    const email = await this.#findEmailOfLongestStandingOwner(team.id);

    if (email) {
      await this.setEmail(team.stripeCustomerId, email);
    }
  }

  /** The address the customer would carry if it were synced now, read from the team or user its id is stored on. */
  async findEmailOfCustomer(customerId: string): Promise<string | undefined> {
    const team = await this.organizationRepository.findOneBy({ stripeCustomerId: customerId, type: "team" });

    if (team) return await this.#findEmailOfLongestStandingOwner(team.id);

    const user = await this.userRepository.findOneBy({ stripeCustomerId: customerId });

    return user?.email ?? undefined;
  }

  async #findEmailOfLongestStandingOwner(organizationId: string): Promise<string | undefined> {
    const owners = await this.organizationMemberRepository.findOwners(organizationId);

    return owners.find(owner => !!owner.email)?.email ?? undefined;
  }

  async setEmail(customerId: string, email: string): Promise<void> {
    try {
      await this.stripe.customers.update(customerId, { email });
    } catch (error) {
      if (!isResourceMissing(error)) throw error;
    }
  }

  async deleteCustomer(customerId: string): Promise<void> {
    try {
      await this.stripe.customers.del(customerId);
    } catch (error) {
      if (isResourceMissing(error)) return;
      throw error;
    }
  }

  /** Keeps the customer, so the payments and invoices filed under it stay on record. */
  async detachPaymentMethods(customerId: string): Promise<void> {
    let page: Stripe.ApiList<Stripe.PaymentMethod>;

    do {
      page = await this.#listPaymentMethods(customerId);

      for (const paymentMethod of page.data) {
        await this.#detachPaymentMethod(paymentMethod.id);
      }
    } while (page.has_more);
  }

  async #listPaymentMethods(customerId: string): Promise<Stripe.ApiList<Stripe.PaymentMethod>> {
    try {
      return await this.stripe.paymentMethods.list({ customer: customerId, limit: MAX_STRIPE_PAGE_SIZE });
    } catch (error) {
      if (isResourceMissing(error)) return { object: "list", data: [], has_more: false, url: "" };
      throw error;
    }
  }

  async #detachPaymentMethod(paymentMethodId: string): Promise<void> {
    try {
      await this.stripe.paymentMethods.detach(paymentMethodId);
    } catch (error) {
      if (!isResourceMissing(error)) throw error;
    }
  }
}

function isResourceMissing(error: unknown): boolean {
  return error instanceof Stripe.errors.StripeInvalidRequestError && error.code === "resource_missing";
}
