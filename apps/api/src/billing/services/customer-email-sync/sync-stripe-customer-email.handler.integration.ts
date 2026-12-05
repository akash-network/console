import { faker } from "@faker-js/faker";
import { afterEach, describe, expect, it } from "bun:test";
import { subDays } from "date-fns";
import nock from "nock";
import { container } from "tsyringe";

import { JOB_NAME } from "@src/core";
import { SyncStripeCustomerEmail, SyncStripeCustomerEmailHandler } from "./sync-stripe-customer-email.handler";

import { seedOrganization, seedOrganizationMember } from "@test/seeders/db/organization.seeder";
import { seedUser } from "@test/seeders/db/user-with-wallet.seeder";
import { expectJobCompleted, useJobWorkers } from "@test/services/job-queue-harness";

const STRIPE_API = "https://api.stripe.com";
const SYNC_JOB = SyncStripeCustomerEmail[JOB_NAME];

const jobWorkers = useJobWorkers(() => [container.resolve(SyncStripeCustomerEmailHandler)]);

describe(SyncStripeCustomerEmailHandler.name, () => {
  afterEach(() => {
    nock.cleanAll();
  });

  it("gives a team's customer the email of its longest-standing owner who has one, run the way a worker runs it", async () => {
    const { seedTeamOwnedBy, emailsSentToStripeFor, run } = await setup();
    const { team, customerId } = await seedTeamOwnedBy([
      { email: faker.internet.email(), ownerForDays: 1 },
      { email: null, ownerForDays: 30 },
      { email: "longest-standing@example.com", ownerForDays: 20 }
    ]);
    const emails = emailsSentToStripeFor(customerId);

    await run({ organizationId: team.id });

    expect(emails).toEqual(["longest-standing@example.com"]);
  });

  it("never picks a billing member or an admin over an owner", async () => {
    const { seedTeamOwnedBy, emailsSentToStripeFor, run } = await setup();
    const { team, customerId } = await seedTeamOwnedBy([{ email: "owner@example.com", ownerForDays: 1 }]);
    const billingMember = await seedUser({ userId: faker.string.uuid(), email: faker.internet.email() });
    await seedOrganizationMember({ organizationId: team.id, userId: billingMember.id, role: "billing", createdAt: subDays(new Date(), 90) });
    const emails = emailsSentToStripeFor(customerId);

    await run({ organizationId: team.id });

    expect(emails).toEqual(["owner@example.com"]);
  });

  it("gives a user's customer the user's email", async () => {
    const { emailsSentToStripeFor, run } = await setup();
    const customerId = `cus_${faker.string.alphanumeric(14)}`;
    const user = await seedUser({ userId: faker.string.uuid(), email: "alice@example.com", stripeCustomerId: customerId });
    const emails = emailsSentToStripeFor(customerId);

    await run({ userId: user.id });

    expect(emails).toEqual(["alice@example.com"]);
  });

  it("completes without writing to Stripe for a team that never set up payments", async () => {
    const { run } = await setup();
    const owner = await seedUser({ userId: faker.string.uuid(), email: faker.internet.email() });
    const team = await seedOrganization();
    await seedOrganizationMember({ organizationId: team.id, userId: owner.id, role: "owner" });
    const stripeWrites = nock(STRIPE_API).post(/.*/).reply(200, {});

    await run({ organizationId: team.id });

    expect(stripeWrites.isDone()).toBe(false);
  });

  it("completes when Stripe no longer has the customer", async () => {
    const { run } = await setup();
    const customerId = `cus_${faker.string.alphanumeric(14)}`;
    const user = await seedUser({ userId: faker.string.uuid(), email: faker.internet.email(), stripeCustomerId: customerId });
    const refused = nock(STRIPE_API)
      .post(`/v1/customers/${customerId}`)
      .reply(404, { error: { type: "invalid_request_error", code: "resource_missing", message: `No such customer: '${customerId}'` } });

    await run({ userId: user.id });

    expect(refused.isDone()).toBe(true);
  });

  async function setup() {
    const { enqueue, startWorkers } = await jobWorkers();

    async function seedTeamOwnedBy(owners: { email: string | null; ownerForDays: number }[]) {
      const customerId = `cus_${faker.string.alphanumeric(14)}`;
      const team = await seedOrganization({ stripeCustomerId: customerId });

      for (const { email, ownerForDays } of owners) {
        const owner = await seedUser({ userId: faker.string.uuid(), email });
        await seedOrganizationMember({ organizationId: team.id, userId: owner.id, role: "owner", createdAt: subDays(new Date(), ownerForDays) });
      }

      return { team, customerId };
    }

    function emailsSentToStripeFor(customerId: string) {
      const emails: (string | null)[] = [];
      nock(STRIPE_API)
        .persist()
        .post(`/v1/customers/${customerId}`)
        .reply((_uri, body) => {
          emails.push(new URLSearchParams(String(body)).get("email"));
          return [200, { id: customerId, object: "customer" }];
        });

      return emails;
    }

    async function run(data: SyncStripeCustomerEmail["data"]) {
      await enqueue(new SyncStripeCustomerEmail(data));
      await startWorkers();
      await expectJobCompleted(SYNC_JOB, { data });
    }

    return { seedTeamOwnedBy, emailsSentToStripeFor, run };
  }
});
