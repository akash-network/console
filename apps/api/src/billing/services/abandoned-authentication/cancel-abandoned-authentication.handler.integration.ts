import { faker } from "@faker-js/faker";
import { afterEach, describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import nock from "nock";
import { container } from "tsyringe";

import type { ApiPgDatabase } from "@src/core";
import { JOB_NAME, POSTGRES_DB, resolveTable } from "@src/core";
import { CancelAbandonedAuthenticationHandler } from "./cancel-abandoned-authentication.handler";
import {
  CancelAbandonedAuthentication,
  cancelAbandonedAuthenticationKeyFor,
  cancelAbandonedAuthenticationOptionsFor
} from "./cancel-abandoned-authentication.job";

import { seedPersonalOrganizationIdOf, seedUser } from "@test/seeders/db/user-with-wallet.seeder";
import { expectJobCompleted, findJobRows, useJobWorkers } from "@test/services/job-queue-harness";

const STRIPE_API = "https://api.stripe.com";

const jobWorkers = useJobWorkers(() => [container.resolve(CancelAbandonedAuthenticationHandler)]);

describe(CancelAbandonedAuthenticationHandler.name, () => {
  afterEach(() => {
    nock.cleanAll();
  });

  it("cancels a top-up whose customer never finished 3DS and records it as canceled, run the way a worker runs it", async () => {
    const { transaction, paymentIntentId, enqueue, startWorkers, findTransaction } = await setup({ status: "requires_action" });
    nock(STRIPE_API).get(`/v1/payment_intents/${paymentIntentId}`).reply(200, { id: paymentIntentId, object: "payment_intent", status: "requires_action" });
    const canceled = nock(STRIPE_API)
      .post(`/v1/payment_intents/${paymentIntentId}/cancel`, body => body.cancellation_reason === "abandoned")
      .reply(200, { id: paymentIntentId, object: "payment_intent", status: "canceled" });

    await enqueue(new CancelAbandonedAuthentication({ transactionId: transaction.id }));
    await startWorkers();

    await expectJobCompleted(CancelAbandonedAuthentication[JOB_NAME], { data: { transactionId: transaction.id } });
    expect(canceled.isDone()).toBe(true);
    expect(await findTransaction(transaction.id)).toMatchObject({ status: "canceled" });
  });

  it("leaves a top-up the customer authenticated after all to its webhook", async () => {
    const { transaction, paymentIntentId, enqueue, startWorkers, findTransaction } = await setup({ status: "requires_action" });
    nock(STRIPE_API).get(`/v1/payment_intents/${paymentIntentId}`).reply(200, { id: paymentIntentId, object: "payment_intent", status: "succeeded" });
    const canceled = nock(STRIPE_API).post(`/v1/payment_intents/${paymentIntentId}/cancel`).reply(200, {});

    await enqueue(new CancelAbandonedAuthentication({ transactionId: transaction.id }));
    await startWorkers();

    await expectJobCompleted(CancelAbandonedAuthentication[JOB_NAME], { data: { transactionId: transaction.id } });
    expect(canceled.isDone()).toBe(false);
    expect(await findTransaction(transaction.id)).toMatchObject({ status: "requires_action" });
  });

  it("records a top-up as canceled when its intent was already canceled at Stripe but the row missed it", async () => {
    const { transaction, paymentIntentId, enqueue, startWorkers, findTransaction } = await setup({ status: "requires_action" });
    nock(STRIPE_API).get(`/v1/payment_intents/${paymentIntentId}`).reply(200, { id: paymentIntentId, object: "payment_intent", status: "canceled" });
    const canceled = nock(STRIPE_API).post(`/v1/payment_intents/${paymentIntentId}/cancel`).reply(200, {});

    await enqueue(new CancelAbandonedAuthentication({ transactionId: transaction.id }));
    await startWorkers();

    await expectJobCompleted(CancelAbandonedAuthentication[JOB_NAME], { data: { transactionId: transaction.id } });
    expect(canceled.isDone()).toBe(false);
    expect(await findTransaction(transaction.id)).toMatchObject({ status: "canceled" });
  });

  it("keeps a top-up its failure webhook already recorded as failed", async () => {
    const { transaction, paymentIntentId, enqueue, startWorkers, findTransaction } = await setup({ status: "failed" });
    const retrieved = nock(STRIPE_API).get(`/v1/payment_intents/${paymentIntentId}`).reply(200, {});

    await enqueue(new CancelAbandonedAuthentication({ transactionId: transaction.id }));
    await startWorkers();

    await expectJobCompleted(CancelAbandonedAuthentication[JOB_NAME], { data: { transactionId: transaction.id } });
    expect(retrieved.isDone()).toBe(false);
    expect(await findTransaction(transaction.id)).toMatchObject({ status: "failed" });
  });

  it("keeps one waiting cleanup per top-up when a replayed charge arms it again", async () => {
    const { transaction, enqueue } = await setup({ status: "requires_action" });
    const job = new CancelAbandonedAuthentication({ transactionId: transaction.id });

    await enqueue(job, cancelAbandonedAuthenticationOptionsFor(transaction.id));
    await enqueue(job, cancelAbandonedAuthenticationOptionsFor(transaction.id));

    const waiting = await findJobRows(CancelAbandonedAuthentication[JOB_NAME], {
      singletonKey: cancelAbandonedAuthenticationKeyFor(transaction.id),
      state: "created"
    });
    expect(waiting).toHaveLength(1);
  });

  async function setup(input: { status: "requires_action" | "failed" }) {
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const table = resolveTable("StripeTransactions");
    const { enqueue, startWorkers } = await jobWorkers();
    const user = await seedUser({ userId: faker.string.uuid() });
    const paymentIntentId = `pi_${faker.string.alphanumeric(14)}`;
    const [transaction] = await db
      .insert(table)
      .values({
        userId: user.id,
        organizationId: await seedPersonalOrganizationIdOf(user.id),
        type: "payment_intent",
        status: input.status,
        amount: 2000,
        currency: "usd",
        stripePaymentIntentId: paymentIntentId
      })
      .returning();

    const findTransaction = async (id: string) => await db.query.StripeTransactions.findFirst({ where: eq(table.id, id) });

    return { transaction, paymentIntentId, enqueue, startWorkers, findTransaction };
  }
});
