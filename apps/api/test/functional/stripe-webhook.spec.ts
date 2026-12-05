import { faker } from "@faker-js/faker";
import { afterEach, beforeAll, describe, expect, it, vi } from "bun:test";
import { addDays, subDays, subSeconds } from "date-fns";
import { eq } from "drizzle-orm";
import nock from "nock";
import stripe from "stripe";
import { container } from "tsyringe";

import { AffiliateRepository } from "@src/affiliate/repositories/affiliate/affiliate.repository";
import { ReferralRepository } from "@src/affiliate/repositories/referral/referral.repository";
import { ReverseDeletedPaymentCommissionHandler } from "@src/affiliate/services/affiliate-commission/reverse-deleted-payment-commission.handler";
import { ReverseDeletedPaymentCommission } from "@src/affiliate/services/affiliate-commission/reverse-deleted-payment-commission.job";
import { SyncAffiliateCommissionHandler } from "@src/affiliate/services/affiliate-commission/sync-affiliate-commission.handler";
import { type AffiliateCommissionSyncTrigger, SyncAffiliateCommission } from "@src/affiliate/services/affiliate-commission/sync-affiliate-commission.job";
import { startJobQueues } from "@src/app/providers/jobs.provider";
import { FirstPurchaseBonusWindowOpened } from "@src/billing/events/first-purchase-bonus-window-opened";
import { BILLING_CONFIG, type BillingConfig } from "@src/billing/providers";
import { StripeTransactionRepository, UserWalletRepository } from "@src/billing/repositories";
import { RefillService } from "@src/billing/services/refill/refill.service";
import type { ApiPgDatabase } from "@src/core";
import { JOB_NAME, POSTGRES_DB, resolveTable } from "@src/core";
import { app } from "@src/rest-app";
import { UserRepository } from "@src/user/repositories";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { seedPaymentCredit } from "@test/seeders/db/payment-credit.seeder";
import { seedPersonalOrganizationIdOf } from "@test/seeders/db/user-with-wallet.seeder";
import { deleteCompletedJobs, expectJobCompleted, findJobRows, makeJobDue, useJobWorkers } from "@test/services/job-queue-harness";

const affiliateCommissionWorkers = useJobWorkers(() => [
  container.resolve(SyncAffiliateCommissionHandler),
  container.resolve(ReverseDeletedPaymentCommissionHandler)
]);

describe("Stripe webhook", () => {
  const userWalletsTable = resolveTable("UserWallets");
  const stripeTransactionsTable = resolveTable("StripeTransactions");
  const paymentCreditsTable = resolveTable("PaymentCredits");
  const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
  const userWalletsQuery = db.query.UserWallets;
  const stripeTransactionRepository = container.resolve(StripeTransactionRepository);
  const billingConfig = container.resolve<BillingConfig>(BILLING_CONFIG);
  const userRepository = container.resolve(UserRepository);

  const generateChargeRefundedPayload = (chargeId: string, customerId: string, amountRefunded: number, previousAmountRefunded = 0, chargeAmount?: number) =>
    JSON.stringify({
      data: {
        object: {
          id: chargeId,
          customer: customerId,
          amount: chargeAmount,
          amount_refunded: amountRefunded,
          refunded: amountRefunded > 0
        },
        previous_attributes: {
          amount_refunded: previousAmountRefunded
        }
      },
      type: "charge.refunded"
    });

  const generateInvoicePayload = ({
    type = "invoice.paid",
    id,
    customer
  }: {
    type?: "invoice.paid" | "invoice.payment_succeeded";
    id: string;
    customer: string;
  }) =>
    JSON.stringify({
      data: {
        object: {
          id,
          object: "invoice",
          customer,
          amount_paid: 0,
          currency: "usd"
        }
      },
      type
    });

  const DISPUTE_OPENED_AT = 1791400000;
  const DISPUTE_FUNDS_WITHDRAWN_AT = 1791400060;
  const DISPUTE_CLOSED_AT = 1791460000;

  const generateDisputeFundsWithdrawnPayload = (chargeId: string) =>
    JSON.stringify({
      created: DISPUTE_FUNDS_WITHDRAWN_AT,
      data: {
        object: {
          id: `dp_${faker.string.alphanumeric(24)}`,
          object: "dispute",
          charge: chargeId,
          status: "needs_response"
        }
      },
      type: "charge.dispute.funds_withdrawn"
    });

  const generateDisputeCreatedPayload = (chargeId: string, status: "needs_response" | "prevented" = "needs_response") =>
    JSON.stringify({
      created: DISPUTE_OPENED_AT,
      data: {
        object: {
          id: `dp_${faker.string.alphanumeric(24)}`,
          object: "dispute",
          charge: chargeId,
          status
        }
      },
      type: "charge.dispute.created"
    });

  const generateDisputeClosedPayload = (chargeId: string, status: "lost" | "won") =>
    JSON.stringify({
      created: DISPUTE_CLOSED_AT,
      data: {
        object: {
          id: `dp_${faker.string.alphanumeric(24)}`,
          object: "dispute",
          charge: chargeId,
          status
        }
      },
      type: "charge.dispute.closed"
    });

  const mockDisputesOf = (chargeId: string, disputes: { id: string; status: stripe.Dispute.Status }[] = []) =>
    nock("https://api.stripe.com")
      .get("/v1/disputes")
      .query({ charge: chargeId, limit: "100" })
      .reply(200, {
        object: "list",
        url: "/v1/disputes",
        has_more: false,
        data: disputes.map(dispute => ({ object: "dispute", charge: chargeId, ...dispute }))
      });

  const getWebhookResponse = async (payload: string) => {
    const stripeWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!stripeWebhookSecret) throw new Error("STRIPE_WEBHOOK_SECRET env variable is not set");

    return await app.request("/v1/stripe-webhook", {
      method: "POST",
      body: payload,
      headers: new Headers({
        "Content-Type": "text/plain",
        "Stripe-Signature": stripe.webhooks.generateTestHeaderString({
          payload,
          secret: stripeWebhookSecret
        })
      })
    });
  };

  beforeAll(async () => {
    await startJobQueues();
  }, 20_000);

  afterEach(() => {
    vi.restoreAllMocks();
    nock.cleanAll();
  });

  describe("POST /v1/stripe-webhook", () => {
    it("answers 400 to a signature that does not verify", async () => {
      const payload = generateInvoicePayload({ id: `in_${faker.string.alphanumeric(24)}`, customer: `cus_${faker.string.alphanumeric(14)}` });

      const response = await app.request("/v1/stripe-webhook", {
        method: "POST",
        body: payload,
        headers: new Headers({
          "Content-Type": "text/plain",
          "Stripe-Signature": stripe.webhooks.generateTestHeaderString({ payload, secret: `whsec_${faker.string.alphanumeric(32)}` })
        })
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ message: "Stripe signature is invalid" });
    });

    it.each(["v1=", "v1"])("answers 400 to a signature header whose %s entry carries no signature", async signatureEntry => {
      const payload = generateInvoicePayload({ id: `in_${faker.string.alphanumeric(24)}`, customer: `cus_${faker.string.alphanumeric(14)}` });

      const response = await app.request("/v1/stripe-webhook", {
        method: "POST",
        body: payload,
        headers: new Headers({
          "Content-Type": "text/plain",
          "Stripe-Signature": `t=${Math.floor(Date.now() / 1000)},${signatureEntry}`
        })
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ message: "Stripe signature is invalid" });
    });

    describe("payment_intent.succeeded", () => {
      it("holds 5% of a referred user's card payment for the referring affiliate and credits it once the hold ends", async () => {
        const paymentIntentId = `pi_${faker.string.alphanumeric(24)}`;
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;
        const amount = 10000;

        const { user, stripeCustomerId } = await setup();
        const { affiliateUser } = await seedReferringAffiliate(user.id);
        const payment = await stripeTransactionRepository.create({
          userId: user.id,
          organizationId: await seedPersonalOrganizationIdOf(user.id),
          type: "payment_intent",
          status: "created",
          amount,
          currency: "usd",
          stripePaymentIntentId: paymentIntentId
        });
        await seedPaymentCredit({ transactionId: payment.id, amount });

        nock("https://api.stripe.com")
          .get(`/v1/charges/${chargeId}`)
          .reply(200, {
            id: chargeId,
            payment_method_details: { card: { brand: "visa", last4: "4242" } },
            receipt_url: "https://pay.stripe.com/receipts/test"
          });

        const response = await getWebhookResponse(
          JSON.stringify({
            data: {
              object: {
                id: paymentIntentId,
                customer: stripeCustomerId,
                amount,
                amount_received: amount,
                latest_charge: chargeId,
                payment_method_types: ["card"],
                metadata: {}
              }
            },
            type: "payment_intent.succeeded"
          })
        );
        await processAffiliateCommissionSyncOf(payment.id, "settlement");

        expect(response.status).toBe(200);
        await expect(stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false })).resolves.toMatchObject({
          userId: affiliateUser.id,
          type: "affiliate_commission",
          status: "pending",
          amount: 500
        });
        await expect(userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, affiliateUser.id) })).resolves.toMatchObject({
          deploymentAllowance: `${billingConfig.TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT}.00`
        });

        await releaseAffiliateCommissionOf(payment.id);

        const commission = await stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false });
        const affiliateWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, affiliateUser.id) });
        expect(commission).toMatchObject({ status: "succeeded", amount: 500 });
        expect(affiliateWallet).toMatchObject({
          deploymentAllowance: `${billingConfig.TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT + 500 * 10000}.00`,
          isTrialing: true
        });
      });

      it("handles duplicate webhook deliveries idempotently", async () => {
        const paymentIntentId = `pi_${faker.string.alphanumeric(24)}`;
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;
        const amount = 10000;

        const { user, stripeCustomerId } = await setup();

        await stripeTransactionRepository.create({
          userId: user.id,
          organizationId: await seedPersonalOrganizationIdOf(user.id),
          type: "payment_intent",
          status: "created",
          amount,
          currency: "usd",
          stripePaymentIntentId: paymentIntentId
        });

        nock("https://api.stripe.com")
          .get(`/v1/charges/${chargeId}`)
          .reply(200, {
            id: chargeId,
            payment_method_details: { card: { brand: "visa", last4: "4242" } },
            receipt_url: "https://pay.stripe.com/receipts/test"
          });

        const payload = JSON.stringify({
          data: {
            object: {
              id: paymentIntentId,
              customer: stripeCustomerId,
              amount,
              amount_received: amount,
              latest_charge: chargeId,
              payment_method_types: ["card"],
              metadata: {}
            }
          },
          type: "payment_intent.succeeded"
        });

        // First webhook delivery
        const response1 = await getWebhookResponse(payload);
        expect(response1.status).toBe(200);

        const walletAfterFirst = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, user.id) });
        // Functional tests run with FEATURE_FLAGS_ENABLE_ALL, so this first $100 purchase earns the 10% first-purchase bonus
        const firstPurchaseBonus = amount / 10;
        const expectedBalance = billingConfig.TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT + (amount + firstPurchaseBonus) * 10000;
        expect(walletAfterFirst?.deploymentAllowance).toBe(`${expectedBalance}.00`);

        // Second webhook delivery (retry) - should not double-credit nor double-grant the bonus
        const response2 = await getWebhookResponse(payload);
        expect(response2.status).toBe(200);

        const walletAfterSecond = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, user.id) });
        // Balance should be unchanged - no double credit
        expect(walletAfterSecond?.deploymentAllowance).toBe(`${expectedBalance}.00`);
      });

      it("tops up wallet when payment intent succeeds", async () => {
        const paymentIntentId = `pi_${faker.string.alphanumeric(24)}`;
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;
        const amount = 10000; // $100 in cents

        // Create user with wallet and Stripe customer ID
        const { user, stripeCustomerId } = await setup();

        // Create a transaction record first (simulating what createPaymentIntent does)
        await stripeTransactionRepository.create({
          userId: user.id,
          organizationId: await seedPersonalOrganizationIdOf(user.id),
          type: "payment_intent",
          status: "created",
          amount,
          currency: "usd",
          stripePaymentIntentId: paymentIntentId
        });

        // Mock the charge retrieval for card details
        nock("https://api.stripe.com")
          .get(`/v1/charges/${chargeId}`)
          .reply(200, {
            id: chargeId,
            payment_method_details: {
              card: {
                brand: "visa",
                last4: "4242"
              }
            },
            receipt_url: "https://pay.stripe.com/receipts/test"
          });

        const payload = JSON.stringify({
          data: {
            object: {
              id: paymentIntentId,
              customer: stripeCustomerId,
              amount,
              amount_received: amount,
              latest_charge: chargeId,
              payment_method_types: ["card"],
              metadata: {}
            }
          },
          type: "payment_intent.succeeded"
        });

        const webhookResponse = await getWebhookResponse(payload);

        const userWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, user.id) });
        const transaction = await stripeTransactionRepository.findByPaymentIntentId(paymentIntentId);

        // Calculate expected balance: trial allowance + payment amount + 10% first-purchase bonus (cents * 10000 multiplier for uakt)
        const firstPurchaseBonus = amount / 10;
        const expectedBalance = billingConfig.TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT + (amount + firstPurchaseBonus) * 10000;

        expect(webhookResponse.status).toBe(200);
        expect(userWallet).toMatchObject({
          userId: user.id,
          deploymentAllowance: `${expectedBalance}.00`,
          isTrialing: false
        });
        expect(transaction).toMatchObject({
          status: "succeeded",
          stripeChargeId: chargeId,
          paymentMethodType: "card",
          bonusAmount: firstPurchaseBonus
        });
      });

      it("caps the first-purchase bonus at $100 for large payments", async () => {
        const paymentIntentId = `pi_${faker.string.alphanumeric(24)}`;
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;
        const amount = 1000000; // $10,000 in cents

        const { user, stripeCustomerId } = await setup();

        await stripeTransactionRepository.create({
          userId: user.id,
          organizationId: await seedPersonalOrganizationIdOf(user.id),
          type: "payment_intent",
          status: "created",
          amount,
          currency: "usd",
          stripePaymentIntentId: paymentIntentId
        });

        nock("https://api.stripe.com")
          .get(`/v1/charges/${chargeId}`)
          .reply(200, {
            id: chargeId,
            payment_method_details: { card: { brand: "visa", last4: "4242" } },
            receipt_url: "https://pay.stripe.com/receipts/test"
          });

        const payload = JSON.stringify({
          data: {
            object: {
              id: paymentIntentId,
              customer: stripeCustomerId,
              amount,
              amount_received: amount,
              latest_charge: chargeId,
              payment_method_types: ["card"],
              metadata: {}
            }
          },
          type: "payment_intent.succeeded"
        });

        const webhookResponse = await getWebhookResponse(payload);

        const userWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, user.id) });
        const transaction = await stripeTransactionRepository.findByPaymentIntentId(paymentIntentId);
        const cappedBonus = 10000; // $100 in cents
        const expectedBalance = billingConfig.TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT + (amount + cappedBonus) * 10000;

        expect(webhookResponse.status).toBe(200);
        expect(userWallet?.deploymentAllowance).toBe(`${expectedBalance}.00`);
        expect(transaction).toMatchObject({ status: "succeeded", bonusAmount: cappedBonus });
      });

      it("does not grant the bonus below the $100 minimum", async () => {
        const paymentIntentId = `pi_${faker.string.alphanumeric(24)}`;
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;
        const amount = 9900; // $99 in cents

        const { user, stripeCustomerId } = await setup();

        await stripeTransactionRepository.create({
          userId: user.id,
          organizationId: await seedPersonalOrganizationIdOf(user.id),
          type: "payment_intent",
          status: "created",
          amount,
          currency: "usd",
          stripePaymentIntentId: paymentIntentId
        });

        nock("https://api.stripe.com")
          .get(`/v1/charges/${chargeId}`)
          .reply(200, {
            id: chargeId,
            payment_method_details: { card: { brand: "visa", last4: "4242" } },
            receipt_url: "https://pay.stripe.com/receipts/test"
          });

        const payload = JSON.stringify({
          data: {
            object: {
              id: paymentIntentId,
              customer: stripeCustomerId,
              amount,
              amount_received: amount,
              latest_charge: chargeId,
              payment_method_types: ["card"],
              metadata: {}
            }
          },
          type: "payment_intent.succeeded"
        });

        const webhookResponse = await getWebhookResponse(payload);

        const userWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, user.id) });
        const transaction = await stripeTransactionRepository.findByPaymentIntentId(paymentIntentId);
        const expectedBalance = billingConfig.TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT + amount * 10000;

        expect(webhookResponse.status).toBe(200);
        expect(userWallet?.deploymentAllowance).toBe(`${expectedBalance}.00`);
        expect(transaction).toMatchObject({ status: "succeeded", bonusAmount: 0 });
      });

      it("does not grant the bonus once the first paid purchase is more than 7 days old", async () => {
        const paymentIntentId = `pi_${faker.string.alphanumeric(24)}`;
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;
        const amount = 10000;

        const { user, stripeCustomerId } = await setup();

        await stripeTransactionRepository.create({
          userId: user.id,
          organizationId: await seedPersonalOrganizationIdOf(user.id),
          type: "payment_intent",
          status: "succeeded",
          amount: 2000,
          currency: "usd",
          stripePaymentIntentId: `pi_${faker.string.alphanumeric(24)}`,
          createdAt: subDays(new Date(), 8)
        });

        await stripeTransactionRepository.create({
          userId: user.id,
          organizationId: await seedPersonalOrganizationIdOf(user.id),
          type: "payment_intent",
          status: "created",
          amount,
          currency: "usd",
          stripePaymentIntentId: paymentIntentId
        });

        nock("https://api.stripe.com")
          .get(`/v1/charges/${chargeId}`)
          .reply(200, {
            id: chargeId,
            payment_method_details: { card: { brand: "visa", last4: "4242" } },
            receipt_url: "https://pay.stripe.com/receipts/test"
          });

        const payload = JSON.stringify({
          data: {
            object: {
              id: paymentIntentId,
              customer: stripeCustomerId,
              amount,
              amount_received: amount,
              latest_charge: chargeId,
              payment_method_types: ["card"],
              metadata: {}
            }
          },
          type: "payment_intent.succeeded"
        });

        const webhookResponse = await getWebhookResponse(payload);

        const userWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, user.id) });
        const transaction = await stripeTransactionRepository.findByPaymentIntentId(paymentIntentId);
        const expectedBalance = billingConfig.TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT + amount * 10000;

        expect(webhookResponse.status).toBe(200);
        expect(userWallet?.deploymentAllowance).toBe(`${expectedBalance}.00`);
        expect(transaction).toMatchObject({ status: "succeeded", bonusAmount: 0 });
      });

      it("opens the first-purchase bonus window for 7 days after a small first purchase on a personal account", async () => {
        const paymentIntentId = `pi_${faker.string.alphanumeric(24)}`;
        const { user, stripeCustomerId } = await setup();
        await stripeTransactionRepository.create({
          userId: user.id,
          organizationId: await seedPersonalOrganizationIdOf(user.id),
          type: "payment_intent",
          status: "created",
          amount: 2000,
          currency: "usd",
          stripePaymentIntentId: paymentIntentId
        });

        const webhookResponse = await getWebhookResponse(paymentIntentSucceededPayload({ paymentIntentId, stripeCustomerId, amount: 2000 }));

        const transaction = await stripeTransactionRepository.findByPaymentIntentId(paymentIntentId);
        const windowsOpened = await findJobRows(FirstPurchaseBonusWindowOpened[JOB_NAME], { data: { userId: user.id } });
        expect(webhookResponse.status).toBe(200);
        expect(windowsOpened.map(({ data }) => data)).toEqual([
          { userId: user.id, reason: "small_first_purchase", closesAt: addDays(transaction!.createdAt, 7).toISOString(), version: 1 }
        ]);
      });

      it("opens no first-purchase bonus window for a small purchase that follows an earlier one", async () => {
        const paymentIntentId = `pi_${faker.string.alphanumeric(24)}`;
        const { user, stripeCustomerId } = await setup();
        await stripeTransactionRepository.create({
          userId: user.id,
          organizationId: await seedPersonalOrganizationIdOf(user.id),
          type: "payment_intent",
          status: "succeeded",
          amount: 2000,
          currency: "usd",
          stripePaymentIntentId: `pi_${faker.string.alphanumeric(24)}`,
          createdAt: subDays(new Date(), 1)
        });
        await stripeTransactionRepository.create({
          userId: user.id,
          organizationId: await seedPersonalOrganizationIdOf(user.id),
          type: "payment_intent",
          status: "created",
          amount: 2000,
          currency: "usd",
          stripePaymentIntentId: paymentIntentId
        });

        const webhookResponse = await getWebhookResponse(paymentIntentSucceededPayload({ paymentIntentId, stripeCustomerId, amount: 2000 }));

        expect(webhookResponse.status).toBe(200);
        expect(await findJobRows(FirstPurchaseBonusWindowOpened[JOB_NAME], { data: { userId: user.id } })).toEqual([]);
      });

      it("grants the bonus exactly once when two first purchases are delivered concurrently", async () => {
        const amount = 10000;
        const paymentIntentIds = [`pi_${faker.string.alphanumeric(24)}`, `pi_${faker.string.alphanumeric(24)}`];
        const chargeIds = [`ch_${faker.string.alphanumeric(24)}`, `ch_${faker.string.alphanumeric(24)}`];

        const { user, stripeCustomerId } = await setup();

        for (const paymentIntentId of paymentIntentIds) {
          await stripeTransactionRepository.create({
            userId: user.id,
            organizationId: await seedPersonalOrganizationIdOf(user.id),
            type: "payment_intent",
            status: "created",
            amount,
            currency: "usd",
            stripePaymentIntentId: paymentIntentId
          });
        }

        for (const chargeId of chargeIds) {
          nock("https://api.stripe.com")
            .get(`/v1/charges/${chargeId}`)
            .reply(200, {
              id: chargeId,
              payment_method_details: { card: { brand: "visa", last4: "4242" } },
              receipt_url: "https://pay.stripe.com/receipts/test"
            });
        }

        const payloads = paymentIntentIds.map((paymentIntentId, index) =>
          JSON.stringify({
            data: {
              object: {
                id: paymentIntentId,
                customer: stripeCustomerId,
                amount,
                amount_received: amount,
                latest_charge: chargeIds[index],
                payment_method_types: ["card"],
                metadata: {}
              }
            },
            type: "payment_intent.succeeded"
          })
        );

        const responses = await Promise.all(payloads.map(payload => getWebhookResponse(payload)));
        responses.forEach(response => expect(response.status).toBe(200));

        // The user-row lock serializes the two eligibility checks: whichever webhook commits
        // first wins the bonus, the other sees a prior completed purchase and grants none
        const transactions = await Promise.all(paymentIntentIds.map(id => stripeTransactionRepository.findByPaymentIntentId(id)));
        const bonusAmounts = transactions.map(transaction => transaction?.bonusAmount ?? 0).sort((a, b) => a - b);
        expect(bonusAmounts).toEqual([0, amount / 10]);

        const userWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, user.id) });
        const expectedBalance = billingConfig.TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT + (amount * 2 + amount / 10) * 10000;
        expect(userWallet?.deploymentAllowance).toBe(`${expectedBalance}.00`);
      });
    });

    describe("invoice.payment_succeeded", () => {
      it("does not grant the bonus for coupon claims nor consume the user's eligibility", async () => {
        const invoiceId = `in_${faker.string.alphanumeric(24)}`;
        const paymentIntentId = `pi_${faker.string.alphanumeric(24)}`;
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;
        const couponAmount = 15000; // $150 coupon, above the bonus minimum
        const purchaseAmount = 10000; // $100 first real purchase

        const { user, stripeCustomerId } = await setup();

        // Coupon claim redeemed via invoice
        await stripeTransactionRepository.create({
          userId: user.id,
          organizationId: await seedPersonalOrganizationIdOf(user.id),
          type: "coupon_claim",
          status: "created",
          amount: couponAmount,
          currency: "usd",
          stripeInvoiceId: invoiceId
        });

        const invoicePayload = JSON.stringify({
          data: {
            object: {
              id: invoiceId,
              customer: stripeCustomerId
            }
          },
          type: "invoice.payment_succeeded"
        });

        const invoiceResponse = await getWebhookResponse(invoicePayload);
        expect(invoiceResponse.status).toBe(200);

        const couponTransaction = await stripeTransactionRepository.findByInvoiceId(invoiceId);
        const walletAfterCoupon = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, user.id) });
        const balanceAfterCoupon = billingConfig.TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT + couponAmount * 10000;

        // Coupon credits only its own amount - no bonus
        expect(couponTransaction).toMatchObject({ status: "succeeded", bonusAmount: 0 });
        expect(walletAfterCoupon?.deploymentAllowance).toBe(`${balanceAfterCoupon}.00`);

        // A later first real purchase still earns the bonus - the coupon did not consume eligibility
        await stripeTransactionRepository.create({
          userId: user.id,
          organizationId: await seedPersonalOrganizationIdOf(user.id),
          type: "payment_intent",
          status: "created",
          amount: purchaseAmount,
          currency: "usd",
          stripePaymentIntentId: paymentIntentId
        });

        nock("https://api.stripe.com")
          .get(`/v1/charges/${chargeId}`)
          .reply(200, {
            id: chargeId,
            payment_method_details: { card: { brand: "visa", last4: "4242" } },
            receipt_url: "https://pay.stripe.com/receipts/test"
          });

        const purchasePayload = JSON.stringify({
          data: {
            object: {
              id: paymentIntentId,
              customer: stripeCustomerId,
              amount: purchaseAmount,
              amount_received: purchaseAmount,
              latest_charge: chargeId,
              payment_method_types: ["card"],
              metadata: {}
            }
          },
          type: "payment_intent.succeeded"
        });

        const purchaseResponse = await getWebhookResponse(purchasePayload);
        expect(purchaseResponse.status).toBe(200);

        const purchaseTransaction = await stripeTransactionRepository.findByPaymentIntentId(paymentIntentId);
        const walletAfterPurchase = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, user.id) });
        const purchaseBonus = purchaseAmount / 10;
        const balanceAfterPurchase = balanceAfterCoupon + (purchaseAmount + purchaseBonus) * 10000;

        expect(purchaseTransaction).toMatchObject({ status: "succeeded", bonusAmount: purchaseBonus });
        expect(walletAfterPurchase?.deploymentAllowance).toBe(`${balanceAfterPurchase}.00`);
      });
    });

    describe("when the team that paid was deleted before the payment was credited", () => {
      it("refunds the payment once however often Stripe delivers its success", async () => {
        const { transaction, payload, refundRequests } = await seedDeletedTeamPayment();

        const responses = [await getWebhookResponse(payload), await getWebhookResponse(payload), await getWebhookResponse(payload)];

        expect(responses.map(response => response.status)).toEqual([200, 200, 200]);
        expect(refundRequests()).toBe(1);
        expect(await stripeTransactionRepository.findById(transaction.id)).toMatchObject({ status: "refunded", amountRefunded: transaction.amount });
        expect(await db.query.PaymentCredits.findFirst({ where: eq(paymentCreditsTable.transactionId, transaction.id) })).toBeUndefined();
      });

      it.each([
        { credit: "landed", expectedStatus: 409 },
        { credit: "pending", expectedStatus: 503 }
      ] as const)("refunds nothing while the payment's credit is $credit", async ({ credit, expectedStatus }) => {
        const { transaction, payload, refundRequests } = await seedDeletedTeamPayment({ credit });

        const response = await getWebhookResponse(payload);

        expect(response.status).toBe(expectedStatus);
        expect(refundRequests()).toBe(0);
        expect(await stripeTransactionRepository.findById(transaction.id)).toMatchObject({ status: "created", amountRefunded: 0 });
      });

      it("records a payment already refunded in full by hand and acknowledges its success", async () => {
        const { transaction, payload } = await seedDeletedTeamPayment({ earlierRefunds: [{ amount: 5000, status: "succeeded" }] });

        const response = await getWebhookResponse(payload);

        expect(response.status).toBe(200);
        expect(await stripeTransactionRepository.findById(transaction.id)).toMatchObject({ status: "refunded", amountRefunded: 5000 });
      });

      it("keeps refusing a payment refunded only in part", async () => {
        const { transaction, payload } = await seedDeletedTeamPayment({ earlierRefunds: [{ amount: 2000, status: "succeeded" }] });

        const response = await getWebhookResponse(payload);

        expect(response.status).toBe(409);
        expect(await stripeTransactionRepository.findById(transaction.id)).toMatchObject({ status: "created", amountRefunded: 0 });
      });

      it("refuses the delivery so Stripe retries it when the refund fails straight away", async () => {
        const { transaction, payload } = await seedDeletedTeamPayment({ refundStatus: "failed" });

        const response = await getWebhookResponse(payload);

        expect(response.status).toBe(502);
        expect(await stripeTransactionRepository.findById(transaction.id)).toMatchObject({ status: "created", amountRefunded: 0 });
      });

      it("takes nothing back when Stripe reports the refund it made", async () => {
        const { transaction, payload, stripeCustomerId, paymentIntentId } = await seedDeletedTeamPayment();
        const reduceWalletBalance = vi.spyOn(container.resolve(RefillService), "reduceWalletBalance");
        await getWebhookResponse(payload);

        const response = await getWebhookResponse(
          JSON.stringify({
            data: {
              object: {
                id: `ch_${faker.string.alphanumeric(24)}`,
                customer: stripeCustomerId,
                payment_intent: paymentIntentId,
                amount_refunded: transaction.amount,
                refunded: true
              }
            },
            type: "charge.refunded"
          })
        );

        expect(response.status).toBe(200);
        expect(reduceWalletBalance).not.toHaveBeenCalled();
        expect(await stripeTransactionRepository.findById(transaction.id)).toMatchObject({ status: "refunded", amountRefunded: transaction.amount });
      });
    });

    describe("payment_intent.payment_failed", () => {
      it("updates transaction status to failed", async () => {
        const paymentIntentId = `pi_${faker.string.alphanumeric(24)}`;
        const amount = 5000;

        const { user, stripeCustomerId } = await setup();

        const topUp = await stripeTransactionRepository.create({
          userId: user.id,
          organizationId: await seedPersonalOrganizationIdOf(user.id),
          type: "payment_intent",
          status: "created",
          amount,
          currency: "usd",
          stripePaymentIntentId: paymentIntentId
        });

        const payload = JSON.stringify({
          data: {
            object: {
              id: paymentIntentId,
              customer: stripeCustomerId,
              amount,
              metadata: { internal_transaction_id: topUp.id },
              last_payment_error: {
                message: "Your card was declined."
              }
            }
          },
          type: "payment_intent.payment_failed"
        });

        const webhookResponse = await getWebhookResponse(payload);
        const transaction = await stripeTransactionRepository.findByPaymentIntentId(paymentIntentId);

        expect(webhookResponse.status).toBe(200);
        expect(transaction).toMatchObject({
          status: "failed",
          errorMessage: "Your card was declined."
        });
      });
    });

    describe("charge.refunded", () => {
      it("handles duplicate refund webhook deliveries idempotently", async () => {
        const paymentIntentId = `pi_${faker.string.alphanumeric(24)}`;
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;
        const amount = 50;

        const { user, stripeCustomerId } = await setup();

        await stripeTransactionRepository.create({
          userId: user.id,
          organizationId: await seedPersonalOrganizationIdOf(user.id),
          type: "payment_intent",
          status: "succeeded",
          amount,
          currency: "usd",
          stripePaymentIntentId: paymentIntentId,
          stripeChargeId: chargeId
        });

        const payload = generateChargeRefundedPayload(chargeId, stripeCustomerId, amount, 0);

        // First webhook delivery
        const response1 = await getWebhookResponse(payload);
        expect(response1.status).toBe(200);

        const walletAfterFirst = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, user.id) });
        const balanceAfterFirstRefund = walletAfterFirst?.deploymentAllowance;

        // Second webhook delivery (retry) - should not double-deduct
        const response2 = await getWebhookResponse(payload);
        expect(response2.status).toBe(200);

        const walletAfterSecond = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, user.id) });
        // Balance should be unchanged - no double deduction
        expect(walletAfterSecond?.deploymentAllowance).toBe(balanceAfterFirstRefund);
      });

      it("deducts the refund exactly once when duplicate deliveries arrive concurrently", async () => {
        const paymentIntentId = `pi_${faker.string.alphanumeric(24)}`;
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;
        const amount = 50;

        const { user, stripeCustomerId } = await setup();

        await stripeTransactionRepository.create({
          userId: user.id,
          organizationId: await seedPersonalOrganizationIdOf(user.id),
          type: "payment_intent",
          status: "succeeded",
          amount,
          currency: "usd",
          stripePaymentIntentId: paymentIntentId,
          stripeChargeId: chargeId
        });

        const payload = generateChargeRefundedPayload(chargeId, stripeCustomerId, amount, 0);

        // The transaction-row lock serializes the two deliveries: the loser re-reads the
        // committed amountRefunded and bails on the idempotency check
        const responses = await Promise.all([getWebhookResponse(payload), getWebhookResponse(payload)]);
        responses.forEach(response => expect(response.status).toBe(200));

        const userWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, user.id) });
        const expectedBalance = billingConfig.TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT - amount * 10000;
        expect(userWallet?.deploymentAllowance).toBe(`${expectedBalance}.00`);
      });

      it("reduces wallet balance and updates transaction status on full refund", async () => {
        const paymentIntentId = `pi_${faker.string.alphanumeric(24)}`;
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;
        // Use small amount that fits within trial allowance (trial allowance is ~$2)
        const amount = 50; // 50 cents = $0.50

        const { user, stripeCustomerId } = await setup();

        // Create a succeeded transaction
        await stripeTransactionRepository.create({
          userId: user.id,
          organizationId: await seedPersonalOrganizationIdOf(user.id),
          type: "payment_intent",
          status: "succeeded",
          amount,
          currency: "usd",
          stripePaymentIntentId: paymentIntentId,
          stripeChargeId: chargeId
        });

        const payload = generateChargeRefundedPayload(chargeId, stripeCustomerId, amount, 0);
        const webhookResponse = await getWebhookResponse(payload);
        const transaction = await stripeTransactionRepository.findByChargeId(chargeId);

        expect(webhookResponse.status).toBe(200);
        expect(transaction).toMatchObject({
          status: "refunded"
        });
      });

      it("handles partial refunds correctly using delta calculation", async () => {
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;
        const paymentIntentId = `pi_${faker.string.alphanumeric(24)}`;
        // Use small amounts that fit within trial allowance
        const totalAmount = 100; // $1.00
        const firstRefund = 30; // $0.30
        const secondRefund = 20; // $0.20

        const { user, stripeCustomerId } = await setup();

        await stripeTransactionRepository.create({
          userId: user.id,
          organizationId: await seedPersonalOrganizationIdOf(user.id),
          type: "payment_intent",
          status: "succeeded",
          amount: totalAmount,
          currency: "usd",
          stripePaymentIntentId: paymentIntentId,
          stripeChargeId: chargeId
        });

        // First partial refund: $0.30
        const payload1 = JSON.stringify({
          data: {
            object: {
              id: chargeId,
              customer: stripeCustomerId,
              amount_refunded: firstRefund,
              refunded: false // Not fully refunded
            },
            previous_attributes: {
              amount_refunded: 0
            }
          },
          type: "charge.refunded"
        });

        const response1 = await getWebhookResponse(payload1);
        expect(response1.status).toBe(200);

        // Transaction should still be "succeeded" (not fully refunded)
        let transaction = await stripeTransactionRepository.findByChargeId(chargeId);
        expect(transaction?.status).toBe("succeeded");

        // Second partial refund: $0.20 more (total now $0.50)
        const payload2 = JSON.stringify({
          data: {
            object: {
              id: chargeId,
              customer: stripeCustomerId,
              amount_refunded: firstRefund + secondRefund,
              refunded: false
            },
            previous_attributes: {
              amount_refunded: firstRefund
            }
          },
          type: "charge.refunded"
        });

        const response2 = await getWebhookResponse(payload2);
        expect(response2.status).toBe(200);

        transaction = await stripeTransactionRepository.findByChargeId(chargeId);
        expect(transaction?.status).toBe("succeeded"); // Still not fully refunded
      });

      it("shrinks the referring affiliate's held commission to the part of the referred user's payment that was not refunded", async () => {
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;

        const { user, stripeCustomerId } = await setup();
        const { payment, affiliateUser } = await seedCommissionedPayment({
          payerId: user.id,
          chargeId,
          amount: 10000,
          commission: 500,
          commissionStatus: "pending"
        });

        const response = await getWebhookResponse(generateChargeRefundedPayload(chargeId, stripeCustomerId, 4000));
        await processAffiliateCommissionSyncOf(payment.id, "refund");

        const commission = await stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false });
        const affiliateWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, affiliateUser.id) });

        expect(response.status).toBe(200);
        expect(commission).toMatchObject({ status: "pending", amount: 500, amountRefunded: 200 });
        expect(affiliateWallet?.deploymentAllowance).toBe("0.00");
      });

      it("takes back the referring affiliate's credited commission on the refunded part of a referred user's payment", async () => {
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;

        const { user, stripeCustomerId } = await setup();
        const { payment, affiliateUser } = await seedCommissionedPayment({ payerId: user.id, chargeId, amount: 10000, commission: 500 });

        const response = await getWebhookResponse(generateChargeRefundedPayload(chargeId, stripeCustomerId, 4000));
        await processAffiliateCommissionSyncOf(payment.id, "refund");

        const commission = await stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false });
        const affiliateWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, affiliateUser.id) });

        expect(response.status).toBe(200);
        expect(commission).toMatchObject({ status: "succeeded", amount: 500, amountRefunded: 200 });
        expect(affiliateWallet?.deploymentAllowance).toBe(`${(500 - 200) * 10000}.00`);
      });

      it("takes back the referring affiliate's credited commission on the refunded part of a payment whose payer deleted their account", async () => {
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;

        const { user, stripeCustomerId } = await setup();
        const { affiliateUser, commission: credited } = await seedCommissionedPayment({ payerId: user.id, chargeId, amount: 10000, commission: 500 });
        await userRepository.deleteById(user.id);

        const response = await getWebhookResponse(generateChargeRefundedPayload(chargeId, stripeCustomerId, 4000, 0, 10000));
        await processCommissionReversalOfDeletedPayment(chargeId);

        const commission = await stripeTransactionRepository.findById(credited.id);
        const affiliateWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, affiliateUser.id) });

        expect(response.status).toBe(200);
        expect(commission).toMatchObject({ status: "succeeded", amount: 500, amountRefunded: 200, sourceTransactionId: null });
        expect(affiliateWallet?.deploymentAllowance).toBe(`${(500 - 200) * 10000}.00`);
      });

      it("cancels the referring affiliate's held commission when a payment whose payer deleted their account is fully refunded", async () => {
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;

        const { user, stripeCustomerId } = await setup();
        const { affiliateUser, commission: held } = await seedCommissionedPayment({
          payerId: user.id,
          chargeId,
          amount: 10000,
          commission: 500,
          commissionStatus: "pending"
        });
        await userRepository.deleteById(user.id);

        const response = await getWebhookResponse(generateChargeRefundedPayload(chargeId, stripeCustomerId, 10000, 0, 10000));
        await processCommissionReversalOfDeletedPayment(chargeId);

        const commission = await stripeTransactionRepository.findById(held.id);
        const affiliateWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, affiliateUser.id) });

        expect(response.status).toBe(200);
        expect(commission).toMatchObject({ status: "canceled", amount: 500, amountRefunded: 500 });
        expect(affiliateWallet?.deploymentAllowance).toBe("0.00");
      });
    });

    describe("charge.dispute.closed", () => {
      it("takes back the referring affiliate's whole credited commission when Console loses a dispute over a payment whose payer deleted their account", async () => {
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;

        const { user } = await setup();
        const { affiliateUser, commission: credited } = await seedCommissionedPayment({ payerId: user.id, chargeId, amount: 10000, commission: 500 });
        await userRepository.deleteById(user.id);

        const response = await getWebhookResponse(generateDisputeClosedPayload(chargeId, "lost"));
        await processCommissionReversalOfDeletedPayment(chargeId);

        const commission = await stripeTransactionRepository.findById(credited.id);
        const affiliateWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, affiliateUser.id) });

        expect(response.status).toBe(200);
        expect(commission).toMatchObject({ status: "refunded", amount: 500, amountRefunded: 500, sourceTransactionId: null });
        expect(affiliateWallet?.deploymentAllowance).toBe("0.00");
      });

      it("keeps the referring affiliate's credited commission when Console wins a dispute over a payment whose payer deleted their account", async () => {
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;

        const { user } = await setup();
        const { affiliateUser, commission: credited } = await seedCommissionedPayment({ payerId: user.id, chargeId, amount: 10000, commission: 500 });
        await userRepository.deleteById(user.id);
        mockDisputesOf(chargeId);

        const response = await getWebhookResponse(generateDisputeClosedPayload(chargeId, "won"));

        const commission = await stripeTransactionRepository.findById(credited.id);
        const affiliateWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, affiliateUser.id) });

        expect(response.status).toBe(200);
        await expect(findJobRows(ReverseDeletedPaymentCommission[JOB_NAME], { data: { stripeChargeId: chargeId } })).resolves.toEqual([]);
        expect(commission).toMatchObject({ status: "succeeded", amount: 500, amountRefunded: 0 });
        expect(affiliateWallet?.deploymentAllowance).toBe(`${500 * 10000}.00`);
      });

      it("cancels the referring affiliate's held commission when Console loses a dispute over the referred payment", async () => {
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;

        const { user } = await setup();
        const { payment } = await seedCommissionedPayment({ payerId: user.id, chargeId, amount: 10000, commission: 500, commissionStatus: "pending" });

        const response = await getWebhookResponse(generateDisputeClosedPayload(chargeId, "lost"));
        await processAffiliateCommissionSyncOf(payment.id, "dispute");

        expect(response.status).toBe(200);
        await expect(stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false })).resolves.toMatchObject({
          status: "canceled",
          amount: 500,
          amountRefunded: 500
        });
      });

      it("takes back the referring affiliate's whole credited commission when Console loses a dispute over the referred payment", async () => {
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;

        const { user } = await setup();
        const { payment, affiliateUser } = await seedCommissionedPayment({ payerId: user.id, chargeId, amount: 10000, commission: 500 });

        const response = await getWebhookResponse(generateDisputeClosedPayload(chargeId, "lost"));
        await processAffiliateCommissionSyncOf(payment.id, "dispute");

        const disputedPayment = await stripeTransactionRepository.findById(payment.id);
        const commission = await stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false });
        const affiliateWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, affiliateUser.id) });
        const payerWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, user.id) });

        expect(response.status).toBe(200);
        expect(disputedPayment?.disputeLostAt).toEqual(new Date(DISPUTE_CLOSED_AT * 1000));
        expect(commission).toMatchObject({ status: "refunded", amount: 500, amountRefunded: 500 });
        expect(affiliateWallet?.deploymentAllowance).toBe("0.00");
        expect(payerWallet?.deploymentAllowance).toBe(`${billingConfig.TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT}.00`);
      });

      it("keeps the referring affiliate's credited commission when Console wins the dispute", async () => {
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;

        const { user } = await setup();
        const { payment, affiliateUser } = await seedCommissionedPayment({ payerId: user.id, chargeId, amount: 10000, commission: 500 });
        mockDisputesOf(chargeId);

        const response = await getWebhookResponse(generateDisputeClosedPayload(chargeId, "won"));
        await processAffiliateCommissionSyncOf(payment.id, "dispute");

        const undisputedPayment = await stripeTransactionRepository.findById(payment.id);
        const commission = await stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false });
        const affiliateWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, affiliateUser.id) });

        expect(response.status).toBe(200);
        expect(undisputedPayment).toMatchObject({ disputeClosedAt: new Date(DISPUTE_CLOSED_AT * 1000), disputeLostAt: null });
        expect(commission).toMatchObject({ status: "succeeded", amountRefunded: 0 });
        expect(affiliateWallet?.deploymentAllowance).toBe(`${500 * 10000}.00`);
      });

      it("credits the referring affiliate's commission held past its hold once Console wins the dispute", async () => {
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;

        const { user } = await setup();
        const { payment, affiliateUser } = await seedCommissionedPayment({
          payerId: user.id,
          chargeId,
          amount: 10000,
          commission: 500,
          commissionStatus: "pending",
          commissionHeldSince: subSeconds(new Date(), billingConfig.AFFILIATE_COMMISSION_HOLD_SECONDS + 60)
        });
        await getWebhookResponse(generateDisputeCreatedPayload(chargeId));
        mockDisputesOf(chargeId);

        const response = await getWebhookResponse(generateDisputeClosedPayload(chargeId, "won"));
        await processAffiliateCommissionSyncOf(payment.id, "dispute");

        const commission = await stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false });
        const affiliateWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, affiliateUser.id) });

        expect(response.status).toBe(200);
        expect(commission).toMatchObject({ status: "succeeded", amount: 500, amountRefunded: 0 });
        expect(affiliateWallet?.deploymentAllowance).toBe(`${500 * 10000}.00`);
      });

      it("keeps the referring affiliate's commission held past its hold when Console wins one dispute while another on the payment is open", async () => {
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;

        const { user } = await setup();
        const { payment, affiliateUser } = await seedCommissionedPayment({
          payerId: user.id,
          chargeId,
          amount: 10000,
          commission: 500,
          commissionStatus: "pending",
          commissionHeldSince: subSeconds(new Date(), billingConfig.AFFILIATE_COMMISSION_HOLD_SECONDS + 60)
        });
        await getWebhookResponse(generateDisputeCreatedPayload(chargeId));
        const disputesLookup = mockDisputesOf(chargeId, [{ id: `dp_${faker.string.alphanumeric(24)}`, status: "needs_response" }]);

        const response = await getWebhookResponse(generateDisputeClosedPayload(chargeId, "won"));
        const { enqueue } = await affiliateCommissionWorkers();
        await enqueue(new SyncAffiliateCommission({ transactionId: payment.id, trigger: "release" }));
        await processAffiliateCommissionSyncOf(payment.id, "release");

        const disputedPayment = await stripeTransactionRepository.findById(payment.id);
        const commission = await stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false });
        const affiliateWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, affiliateUser.id) });

        expect(response.status).toBe(200);
        expect(disputesLookup.isDone()).toBe(true);
        expect(disputedPayment).toMatchObject({ disputeOpenedAt: new Date(DISPUTE_OPENED_AT * 1000), disputeClosedAt: null });
        expect(commission).toMatchObject({ status: "pending", amount: 500, amountRefunded: 0 });
        expect(affiliateWallet?.deploymentAllowance).toBe("0.00");
      });
    });

    describe("charge.dispute.funds_withdrawn", () => {
      it("takes back the referring affiliate's credited commission and holds it until the dispute is decided", async () => {
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;

        const { user } = await setup();
        const { payment, affiliateUser, commission: credited } = await seedCommissionedPayment({ payerId: user.id, chargeId, amount: 10000, commission: 500 });

        const response = await getWebhookResponse(generateDisputeFundsWithdrawnPayload(chargeId));
        await processAffiliateCommissionSyncOf(payment.id, "dispute");

        const disputedPayment = await stripeTransactionRepository.findById(payment.id);
        const held = await stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false });
        const affiliateWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, affiliateUser.id) });
        const payerWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, user.id) });

        expect(response.status).toBe(200);
        expect(disputedPayment).toMatchObject({ disputeFundsWithdrawnAt: new Date(DISPUTE_FUNDS_WITHDRAWN_AT * 1000), disputeLostAt: null });
        await expect(stripeTransactionRepository.findById(credited.id)).resolves.toMatchObject({ status: "refunded", amount: 500, amountRefunded: 500 });
        expect(held).toMatchObject({ userId: affiliateUser.id, status: "pending", amount: 500, amountRefunded: 0 });
        expect(held?.id).not.toBe(credited.id);
        expect(affiliateWallet?.deploymentAllowance).toBe("0.00");
        expect(payerWallet?.deploymentAllowance).toBe(`${billingConfig.TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT}.00`);
      });

      it("credits the referring affiliate's commission again once Console wins the dispute", async () => {
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;

        const { user } = await setup();
        const { payment, affiliateUser } = await seedCommissionedPayment({
          payerId: user.id,
          chargeId,
          amount: 10000,
          commission: 500,
          commissionHeldSince: subSeconds(new Date(), billingConfig.AFFILIATE_COMMISSION_HOLD_SECONDS + 60)
        });
        await getWebhookResponse(generateDisputeFundsWithdrawnPayload(chargeId));
        await processAffiliateCommissionSyncOf(payment.id, "dispute");
        await deleteCompletedJobs(SyncAffiliateCommission[JOB_NAME]);
        mockDisputesOf(chargeId);

        const response = await getWebhookResponse(generateDisputeClosedPayload(chargeId, "won"));
        await processAffiliateCommissionSyncOf(payment.id, "dispute");

        const commission = await stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false });
        const affiliateWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, affiliateUser.id) });

        expect(response.status).toBe(200);
        expect(commission).toMatchObject({ status: "succeeded", amount: 500, amountRefunded: 0 });
        expect(affiliateWallet?.deploymentAllowance).toBe(`${500 * 10000}.00`);
      });

      it("leaves the referring affiliate without the commission once Console loses the dispute", async () => {
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;

        const { user } = await setup();
        const { payment, affiliateUser } = await seedCommissionedPayment({ payerId: user.id, chargeId, amount: 10000, commission: 500 });
        await getWebhookResponse(generateDisputeFundsWithdrawnPayload(chargeId));
        await processAffiliateCommissionSyncOf(payment.id, "dispute");
        await deleteCompletedJobs(SyncAffiliateCommission[JOB_NAME]);

        const response = await getWebhookResponse(generateDisputeClosedPayload(chargeId, "lost"));
        await processAffiliateCommissionSyncOf(payment.id, "dispute");

        const commission = await stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false });
        const affiliateWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, affiliateUser.id) });

        expect(response.status).toBe(200);
        expect(commission).toMatchObject({ status: "canceled", amount: 500, amountRefunded: 500 });
        expect(affiliateWallet?.deploymentAllowance).toBe("0.00");
      });
    });

    describe("charge.dispute.created", () => {
      it("records the dispute on the referred payment without touching the affiliate's held commission or any balance", async () => {
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;

        const { user } = await setup();
        const { payment, affiliateUser } = await seedCommissionedPayment({
          payerId: user.id,
          chargeId,
          amount: 10000,
          commission: 500,
          commissionStatus: "pending"
        });

        const response = await getWebhookResponse(generateDisputeCreatedPayload(chargeId));

        const disputedPayment = await stripeTransactionRepository.findById(payment.id);
        const commission = await stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false });
        const affiliateWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, affiliateUser.id) });
        const payerWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, user.id) });

        expect(response.status).toBe(200);
        expect(disputedPayment).toMatchObject({ disputeOpenedAt: new Date(DISPUTE_OPENED_AT * 1000), disputeClosedAt: null, disputeLostAt: null });
        expect(commission).toMatchObject({ status: "pending", amount: 500, amountRefunded: 0 });
        expect(affiliateWallet?.deploymentAllowance).toBe("0.00");
        expect(payerWallet?.deploymentAllowance).toBe(`${billingConfig.TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT}.00`);
        await expect(findJobRows(SyncAffiliateCommission[JOB_NAME], { data: { transactionId: payment.id } })).resolves.toEqual([]);
      });

      it("keeps the referring affiliate's commission held when its hold ends while the payment is disputed", async () => {
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;

        const { user } = await setup();
        const { payment, affiliateUser } = await seedCommissionedPayment({
          payerId: user.id,
          chargeId,
          amount: 10000,
          commission: 500,
          commissionStatus: "pending"
        });

        const response = await getWebhookResponse(generateDisputeCreatedPayload(chargeId));
        const { enqueue } = await affiliateCommissionWorkers();
        await enqueue(new SyncAffiliateCommission({ transactionId: payment.id, trigger: "release" }));
        await processAffiliateCommissionSyncOf(payment.id, "release");

        const commission = await stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false });
        const affiliateWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, affiliateUser.id) });

        expect(response.status).toBe(200);
        expect(commission).toMatchObject({ status: "pending", amount: 500, amountRefunded: 0 });
        expect(affiliateWallet?.deploymentAllowance).toBe("0.00");
      });

      it("credits the referring affiliate's commission at the end of its hold when the dispute was prevented", async () => {
        const chargeId = `ch_${faker.string.alphanumeric(24)}`;

        const { user } = await setup();
        const { payment, affiliateUser } = await seedCommissionedPayment({
          payerId: user.id,
          chargeId,
          amount: 10000,
          commission: 500,
          commissionStatus: "pending",
          commissionHeldSince: subSeconds(new Date(), billingConfig.AFFILIATE_COMMISSION_HOLD_SECONDS + 60)
        });

        const response = await getWebhookResponse(generateDisputeCreatedPayload(chargeId, "prevented"));
        const { enqueue } = await affiliateCommissionWorkers();
        await enqueue(new SyncAffiliateCommission({ transactionId: payment.id, trigger: "release" }));
        await processAffiliateCommissionSyncOf(payment.id, "release");

        const preventedPayment = await stripeTransactionRepository.findById(payment.id);
        const commission = await stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false });
        const affiliateWallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, affiliateUser.id) });

        expect(response.status).toBe(200);
        expect(preventedPayment).toMatchObject({ disputeOpenedAt: null, disputeClosedAt: null });
        expect(commission).toMatchObject({ status: "succeeded", amount: 500, amountRefunded: 0 });
        expect(affiliateWallet?.deploymentAllowance).toBe(`${500 * 10000}.00`);
      });
    });

    describe("invoice.paid (manual credit)", () => {
      it("credits the wallet once and keeps the user trialing for a pre-created manual_credit invoice", async () => {
        const invoiceId = `in_${faker.string.alphanumeric(24)}`;
        const amount = 50000; // $500 in cents

        const { user, stripeCustomerId } = await setup();

        // The admin app pre-creates the pending row (direct DB write) before marking the invoice paid
        await stripeTransactionRepository.create({
          userId: user.id,
          organizationId: await seedPersonalOrganizationIdOf(user.id),
          type: "manual_credit",
          status: "pending",
          amount,
          currency: "usd",
          stripeInvoiceId: invoiceId,
          description: "Enterprise GPU prepay"
        });

        const response = await getWebhookResponse(generateInvoicePayload({ id: invoiceId, customer: stripeCustomerId }));
        expect(response.status).toBe(200);

        const wallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, user.id) });
        const expectedBalance = billingConfig.TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT + amount * 10000;
        expect(wallet).toMatchObject({
          deploymentAllowance: `${expectedBalance}.00`,
          isTrialing: true // a granted credit must not graduate a trial user
        });

        const rows = await db.query.StripeTransactions.findMany({ where: eq(stripeTransactionsTable.stripeInvoiceId, invoiceId) });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ type: "manual_credit", status: "succeeded", amount });
      });

      it("credits exactly once when invoice.paid and invoice.payment_succeeded both fire for the same invoice", async () => {
        const invoiceId = `in_${faker.string.alphanumeric(24)}`;
        const amount = 50000;

        const { user, stripeCustomerId } = await setup();

        await stripeTransactionRepository.create({
          userId: user.id,
          organizationId: await seedPersonalOrganizationIdOf(user.id),
          type: "manual_credit",
          status: "pending",
          amount,
          currency: "usd",
          stripeInvoiceId: invoiceId
        });

        const paidResponse = await getWebhookResponse(generateInvoicePayload({ type: "invoice.paid", id: invoiceId, customer: stripeCustomerId }));
        expect(paidResponse.status).toBe(200);

        const succeededResponse = await getWebhookResponse(
          generateInvoicePayload({ type: "invoice.payment_succeeded", id: invoiceId, customer: stripeCustomerId })
        );
        expect(succeededResponse.status).toBe(200);

        const wallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, user.id) });
        const expectedBalance = billingConfig.TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT + amount * 10000;
        expect(wallet?.deploymentAllowance).toBe(`${expectedBalance}.00`);

        const rows = await db.query.StripeTransactions.findMany({ where: eq(stripeTransactionsTable.stripeInvoiceId, invoiceId) });
        expect(rows).toHaveLength(1);
        expect(rows[0].status).toBe("succeeded");
      });

      it("does not credit for an invoice with no matching transaction (double-credit guard)", async () => {
        const invoiceId = `in_${faker.string.alphanumeric(24)}`;

        const { user, stripeCustomerId } = await setup();

        const response = await getWebhookResponse(generateInvoicePayload({ id: invoiceId, customer: stripeCustomerId }));
        expect(response.status).toBe(200);

        const wallet = await userWalletsQuery.findFirst({ where: eq(userWalletsTable.userId, user.id) });
        expect(wallet?.deploymentAllowance).toBe(`${billingConfig.TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT}.00`);
        expect(wallet?.isTrialing).toBe(true);

        const rows = await db.query.StripeTransactions.findMany({ where: eq(stripeTransactionsTable.stripeInvoiceId, invoiceId) });
        expect(rows).toHaveLength(0);
      });
    });
  });

  async function seedDeletedTeamPayment(
    input: { credit?: "landed" | "pending"; refundStatus?: string; earlierRefunds?: { amount: number; status: string }[] } = {}
  ) {
    const stripeCustomerId = `cus_${faker.string.alphanumeric(14)}`;
    const paymentIntentId = `pi_${faker.string.alphanumeric(24)}`;
    const amount = 5000;
    const { user: owner, organization: team } = await seedOrganizationWithOwner({ stripeCustomerId, deletedAt: new Date() });
    const [transaction] = await db
      .insert(stripeTransactionsTable)
      .values({
        userId: owner.id,
        organizationId: team.id,
        type: "payment_intent",
        status: "created",
        amount,
        currency: "usd",
        stripePaymentIntentId: paymentIntentId
      })
      .returning();

    if (input.credit) {
      await db.insert(paymentCreditsTable).values({ transactionId: transaction.id, status: input.credit, address: createAkashAddress(), amount });
    }

    let refundRequestCount = 0;
    nock("https://api.stripe.com")
      .matchHeader("idempotency-key", `deleted-team-payment-refund:${paymentIntentId}`)
      .post("/v1/refunds", body => new URLSearchParams(body).get("payment_intent") === paymentIntentId)
      .times(3)
      .reply(() => {
        refundRequestCount += 1;

        if (input.earlierRefunds) {
          return [400, { error: { type: "invalid_request_error", code: "charge_already_refunded", message: "Charge has already been refunded." } }];
        }

        return [
          200,
          { id: `re_${faker.string.alphanumeric(24)}`, object: "refund", amount, status: input.refundStatus ?? "succeeded", payment_intent: paymentIntentId }
        ];
      });

    if (input.earlierRefunds) {
      nock("https://api.stripe.com")
        .get("/v1/refunds")
        .query({ payment_intent: paymentIntentId, limit: "100" })
        .reply(200, {
          object: "list",
          url: "/v1/refunds",
          has_more: false,
          data: input.earlierRefunds.map(refund => ({
            id: `re_${faker.string.alphanumeric(24)}`,
            object: "refund",
            payment_intent: paymentIntentId,
            ...refund
          }))
        });
    }

    return {
      transaction,
      stripeCustomerId,
      paymentIntentId,
      payload: paymentIntentSucceededPayload({ paymentIntentId, stripeCustomerId, amount }),
      refundRequests: () => refundRequestCount
    };
  }

  function paymentIntentSucceededPayload({ paymentIntentId, stripeCustomerId, amount }: { paymentIntentId: string; stripeCustomerId: string; amount: number }) {
    return JSON.stringify({
      data: {
        object: { id: paymentIntentId, customer: stripeCustomerId, amount, amount_received: amount, payment_method_types: ["card"], metadata: {} }
      },
      type: "payment_intent.succeeded"
    });
  }

  async function seedReferringAffiliate(referredUserId: string) {
    const { user: affiliateUser, wallet: affiliateWallet } = await seedTrialUser();
    const affiliate = await container.resolve(AffiliateRepository).create({
      userId: affiliateUser.id,
      code: faker.string.alpha({ length: 8, casing: "lower" }),
      approvedAt: new Date(),
      approvedBy: "ops@akash.network"
    });
    await container.resolve(ReferralRepository).createIfAbsent({ referredUserId, affiliateId: affiliate.id });

    return { affiliateUser, affiliateWallet };
  }

  async function seedCommissionedPayment(input: {
    payerId: string;
    chargeId: string;
    amount: number;
    commission: number;
    commissionStatus?: "pending" | "succeeded";
    commissionHeldSince?: Date;
  }) {
    const { affiliateUser, affiliateWallet } = await seedReferringAffiliate(input.payerId);
    const payment = await stripeTransactionRepository.create({
      userId: input.payerId,
      organizationId: await seedPersonalOrganizationIdOf(input.payerId),
      type: "payment_intent",
      status: "succeeded",
      amount: input.amount,
      currency: "usd",
      stripePaymentIntentId: `pi_${faker.string.alphanumeric(24)}`,
      stripeChargeId: input.chargeId
    });
    const commission = await stripeTransactionRepository.createAffiliateCommission({
      userId: affiliateUser.id,
      organizationId: await seedPersonalOrganizationIdOf(affiliateUser.id),
      amount: input.commission,
      sourceTransactionId: payment.id,
      sourceStripeChargeId: input.chargeId
    });
    const isCredited = (input.commissionStatus ?? "succeeded") === "succeeded";
    await stripeTransactionRepository.updateById(commission.id, {
      status: input.commissionStatus ?? "succeeded",
      ...(input.commissionHeldSince && { createdAt: input.commissionHeldSince })
    });
    await container.resolve(UserWalletRepository).updateById(affiliateWallet.id, { deploymentAllowance: isCredited ? input.commission * 10000 : 0 });

    return { payment, affiliateUser, commission };
  }

  async function processAffiliateCommissionSyncOf(transactionId: string, trigger: AffiliateCommissionSyncTrigger) {
    const { startWorkers } = await affiliateCommissionWorkers();
    await startWorkers();
    await expectJobCompleted(SyncAffiliateCommission[JOB_NAME], { data: { transactionId, trigger } });
  }

  async function processCommissionReversalOfDeletedPayment(stripeChargeId: string) {
    const { startWorkers } = await affiliateCommissionWorkers();
    await startWorkers();
    await expectJobCompleted(ReverseDeletedPaymentCommission[JOB_NAME], { data: { stripeChargeId } });
  }

  async function releaseAffiliateCommissionOf(transactionId: string) {
    await makeJobDue(SyncAffiliateCommission[JOB_NAME], { data: { transactionId, trigger: "release" } });
    await processAffiliateCommissionSyncOf(transactionId, "release");
  }

  async function setup() {
    const refillService = container.resolve(RefillService);
    const userWalletRepository = container.resolve(UserWalletRepository);

    vi.spyOn(refillService, "topUpWallet").mockImplementation(async (amountUsd, { userId }, options) => {
      const wallet = await userWalletRepository.findOneBy({ userId });
      if (!wallet) throw new Error(`No wallet found for user ${userId}`);
      // Mirror the real service: only graduate the trial when endTrial is not explicitly false
      const endTrial = options?.endTrial ?? true;
      await userWalletRepository.updateById(wallet.id, {
        deploymentAllowance: wallet.deploymentAllowance + amountUsd * 10000,
        ...(endTrial ? { isTrialing: false } : {})
      });
      return { walletId: wallet.id, address: wallet.address! };
    });

    vi.spyOn(refillService, "reduceWalletBalance").mockImplementation(async (amountUsd, { userId }) => {
      const wallet = await userWalletRepository.findOneBy({ userId });
      if (!wallet) return { shortfallCents: amountUsd };
      await userWalletRepository.updateById(wallet.id, {
        deploymentAllowance: Math.max(0, wallet.deploymentAllowance - amountUsd * 10000)
      });
      return { shortfallCents: Math.max(0, amountUsd * 10000 - wallet.deploymentAllowance) / 10000 };
    });

    return await seedTrialUser();
  }

  async function seedTrialUser() {
    const userWalletRepository = container.resolve(UserWalletRepository);
    const user = await userRepository.create({});
    const stripeCustomerId = `cus_${faker.string.alphanumeric(14)}`;
    await userRepository.updateById(user.id, { stripeCustomerId });
    await seedPersonalOrganizationIdOf(user.id);
    const { wallet: createdWallet } = await userWalletRepository.getOrCreate({ userId: user.id });
    const wallet = { ...createdWallet, address: createAkashAddress() };
    await userWalletRepository.updateById(wallet.id, {
      address: wallet.address,
      isTrialing: true,
      deploymentAllowance: billingConfig.TRIAL_DEPLOYMENT_ALLOWANCE_AMOUNT,
      feeAllowance: billingConfig.TRIAL_FEES_ALLOWANCE_AMOUNT
    });
    return { user, wallet, stripeCustomerId };
  }
});
