import { faker } from "@faker-js/faker";
import { afterEach, describe, expect, it } from "bun:test";
import { sql } from "drizzle-orm";
import { container } from "tsyringe";

import { AffiliateRepository } from "@src/affiliate/repositories/affiliate/affiliate.repository";
import { AffiliateInvitationRepository } from "@src/affiliate/repositories/affiliate-invitation/affiliate-invitation.repository";
import { PaymentCreditRepository } from "@src/billing/repositories/payment-credit/payment-credit.repository";
import { RefundDebitRepository } from "@src/billing/repositories/refund-debit/refund-debit.repository";
import { type ApiPgDatabase, POSTGRES_DB, resolveTable } from "@src/core";
import { getPostgresError } from "@src/core/repositories/base.repository";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { TxService } from "@src/core/services/tx/tx.service";
import type { OrganizationContext } from "@src/organization/types/organization-context";
import { type UserOutput, UserRepository } from "@src/user/repositories";
import { type StripeTransactionInput, StripeTransactionRepository } from "./stripe-transaction.repository";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { seedOrganization, seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { seedPaymentCredit } from "@test/seeders/db/payment-credit.seeder";
import { seedPersonalOrganizationIdOf } from "@test/seeders/db/user-with-wallet.seeder";
import { createOrganizationContext } from "@test/seeders/organization-context.seeder";

describe(StripeTransactionRepository.name, () => {
  describe("findByChargeIds", () => {
    it("returns transactions matching the given charge ids with their bonus amounts", async () => {
      const { stripeTransactionRepository, createTestTransaction } = setup();
      const chargeId1 = `ch_${faker.string.alphanumeric(24)}`;
      const chargeId2 = `ch_${faker.string.alphanumeric(24)}`;
      await createTestTransaction({ stripeChargeId: chargeId1, bonusAmount: 1000 });
      await createTestTransaction({ stripeChargeId: chargeId2, bonusAmount: 0 });

      const result = await stripeTransactionRepository.findByChargeIds([chargeId1, chargeId2]);

      expect(result).toHaveLength(2);
      expect(result.find(transaction => transaction.stripeChargeId === chargeId1)?.bonusAmount).toBe(1000);
      expect(result.find(transaction => transaction.stripeChargeId === chargeId2)?.bonusAmount).toBe(0);
    });

    it("returns only the transactions whose charge ids are requested", async () => {
      const { stripeTransactionRepository, createTestTransaction } = setup();
      const chargeId = `ch_${faker.string.alphanumeric(24)}`;
      await createTestTransaction({ stripeChargeId: chargeId });
      await createTestTransaction({ stripeChargeId: `ch_${faker.string.alphanumeric(24)}` });

      const result = await stripeTransactionRepository.findByChargeIds([chargeId]);

      expect(result).toHaveLength(1);
      expect(result[0].stripeChargeId).toBe(chargeId);
    });

    it("returns an empty array when no charge ids are provided", async () => {
      const { stripeTransactionRepository } = setup();

      const result = await stripeTransactionRepository.findByChargeIds([]);

      expect(result).toEqual([]);
    });
  });

  // The partial unique index on stripe_invoice_id (WHERE NOT NULL) is the one-row-per-invoice
  // invariant that both the coupon path and the admin manual-credit path rely on.
  describe("stripe_invoice_id partial unique index", () => {
    it("rejects a second transaction with the same stripe invoice id", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      const invoiceId = `in_${faker.string.alphanumeric(12)}`;

      await stripeTransactionRepository.create({
        userId: user.id,
        organizationId: await seedPersonalOrganizationIdOf(user.id),
        type: "manual_credit",
        status: "pending",
        amount: 50000,
        currency: "usd",
        stripeInvoiceId: invoiceId
      });

      await expect(
        stripeTransactionRepository.create({
          userId: user.id,
          organizationId: await seedPersonalOrganizationIdOf(user.id),
          type: "manual_credit",
          status: "pending",
          amount: 99999,
          currency: "usd",
          stripeInvoiceId: invoiceId
        })
      ).rejects.toThrow();
    });

    it("allows multiple transactions with a null stripe invoice id", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();

      const first = await stripeTransactionRepository.create({
        userId: user.id,
        organizationId: await seedPersonalOrganizationIdOf(user.id),
        type: "payment_intent",
        status: "succeeded",
        amount: 1000,
        currency: "usd",
        stripeInvoiceId: null
      });

      const second = await stripeTransactionRepository.create({
        userId: user.id,
        organizationId: await seedPersonalOrganizationIdOf(user.id),
        type: "payment_intent",
        status: "succeeded",
        amount: 2000,
        currency: "usd",
        stripeInvoiceId: null
      });

      expect(first.id).not.toBe(second.id);
    });
  });

  describe("findOrCreateByIdempotencyKey", () => {
    it("creates the row on first use of a key", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      const key = `topup_${user.id}_${faker.string.uuid()}`;
      const organizationId = await seedPersonalOrganizationIdOf(user.id);

      const result = await stripeTransactionRepository.findOrCreateByIdempotencyKey(keyedTransactionInput(user.id, organizationId, key));

      expect(result.isNew).toBe(true);
      expect(result.transaction.stripeIdempotencyKey).toBe(key);
      expect(await stripeTransactionRepository.findById(result.transaction.id)).toMatchObject({ stripeIdempotencyKey: key, amount: 10000 });
    });

    it("returns the existing row without creating another on a reused key", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      const key = `topup_${user.id}_${faker.string.uuid()}`;
      const organizationId = await seedPersonalOrganizationIdOf(user.id);

      const first = await stripeTransactionRepository.findOrCreateByIdempotencyKey(keyedTransactionInput(user.id, organizationId, key));
      const second = await stripeTransactionRepository.findOrCreateByIdempotencyKey(keyedTransactionInput(user.id, organizationId, key));

      expect(second.isNew).toBe(false);
      expect(second.transaction.id).toBe(first.transaction.id);
      expect(await stripeTransactionRepository.find({ userId: user.id })).toHaveLength(1);
    });

    it("resolves a concurrent insert race to a single row", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      const key = `topup_${user.id}_${faker.string.uuid()}`;
      const organizationId = await seedPersonalOrganizationIdOf(user.id);

      const [first, second] = await Promise.all([
        stripeTransactionRepository.findOrCreateByIdempotencyKey(keyedTransactionInput(user.id, organizationId, key)),
        stripeTransactionRepository.findOrCreateByIdempotencyKey(keyedTransactionInput(user.id, organizationId, key))
      ]);

      expect(first.transaction.id).toBe(second.transaction.id);
      expect([first.isNew, second.isNew].filter(Boolean)).toHaveLength(1);
      expect(await stripeTransactionRepository.find({ userId: user.id })).toHaveLength(1);
    });

    it("allows multiple rows with a null idempotency key", async () => {
      const { createTestTransaction } = setup();

      const first = await createTestTransaction({ stripeIdempotencyKey: null });
      const second = await createTestTransaction({ stripeIdempotencyKey: null });

      expect(first.id).not.toBe(second.id);
    });

    function keyedTransactionInput(
      userId: string,
      organizationId: string,
      stripeIdempotencyKey: string
    ): StripeTransactionInput & { stripeIdempotencyKey: string } {
      return {
        userId,
        organizationId,
        type: "payment_intent",
        status: "created",
        amount: 10000,
        currency: "usd",
        stripeIdempotencyKey
      };
    }
  });

  describe("updateByIdUnlessSettled", () => {
    it("updates an unsettled row and returns it", async () => {
      const { stripeTransactionRepository, createTestTransaction } = setup();
      const transaction = await createTestTransaction({ status: "created" });

      const updated = await stripeTransactionRepository.updateByIdUnlessSettled(transaction.id, { status: "pending", stripePaymentIntentId: "pi_1" });

      expect(updated).toMatchObject({ id: transaction.id, status: "pending", stripePaymentIntentId: "pi_1" });
    });

    it("updates a failed row so a retried attempt can resume it", async () => {
      const { stripeTransactionRepository, createTestTransaction } = setup();
      const transaction = await createTestTransaction({ status: "failed" });

      const updated = await stripeTransactionRepository.updateByIdUnlessSettled(transaction.id, { status: "requires_action" });

      expect(updated).toMatchObject({ id: transaction.id, status: "requires_action" });
    });

    it.each(["succeeded", "refunded"] as const)("suppresses writes to a %s row", async status => {
      const { stripeTransactionRepository, createTestTransaction } = setup();
      const transaction = await createTestTransaction({ status });

      const updated = await stripeTransactionRepository.updateByIdUnlessSettled(transaction.id, { status: "failed", errorMessage: "stale replay" });

      expect(updated).toBeUndefined();
      expect(await stripeTransactionRepository.findById(transaction.id)).toMatchObject({ status, errorMessage: null });
    });
  });

  describe("updateByPaymentIntentIdUnlessSettled", () => {
    it("updates the unsettled row of the payment intent and returns it", async () => {
      const { stripeTransactionRepository, createTestTransaction } = setup();
      const paymentIntentId = `pi_${faker.string.alphanumeric(24)}`;
      const transaction = await createTestTransaction({ status: "requires_action", stripePaymentIntentId: paymentIntentId });
      const other = await createTestTransaction({ status: "requires_action", stripePaymentIntentId: `pi_${faker.string.alphanumeric(24)}` });

      const updated = await stripeTransactionRepository.updateByPaymentIntentIdUnlessSettled(paymentIntentId, { status: "failed", errorMessage: "declined" });

      expect(updated).toMatchObject({ id: transaction.id, status: "failed", errorMessage: "declined" });
      expect(await stripeTransactionRepository.findById(other.id)).toMatchObject({ status: "requires_action", errorMessage: null });
    });

    it.each(["succeeded", "refunded"] as const)("leaves a %s row of the payment intent as it is", async status => {
      const { stripeTransactionRepository, createTestTransaction } = setup();
      const paymentIntentId = `pi_${faker.string.alphanumeric(24)}`;
      const transaction = await createTestTransaction({ status, stripePaymentIntentId: paymentIntentId });

      const updated = await stripeTransactionRepository.updateByPaymentIntentIdUnlessSettled(paymentIntentId, { status: "canceled" });

      expect(updated).toBeUndefined();
      expect(await stripeTransactionRepository.findById(transaction.id)).toMatchObject({ status });
    });

    it("returns undefined when no row holds the payment intent", async () => {
      const { stripeTransactionRepository } = setup();

      const updated = await stripeTransactionRepository.updateByPaymentIntentIdUnlessSettled(`pi_${faker.string.alphanumeric(24)}`, { status: "failed" });

      expect(updated).toBeUndefined();
    });
  });

  describe("findByOwner", () => {
    it("returns the user's transactions newest first", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), amount: 1000, createdAt: new Date("2024-01-01T00:00:00Z") });
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), amount: 3000, createdAt: new Date("2024-03-01T00:00:00Z") });
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), amount: 2000, createdAt: new Date("2024-02-01T00:00:00Z") });

      const result = await stripeTransactionRepository.findByOwner({ owner: { userId: user.id } });

      expect(result.map(transaction => transaction.amount)).toEqual([3000, 2000, 1000]);
    });

    it("paginates with limit and offset", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), amount: 1000, createdAt: new Date("2024-01-01T00:00:00Z") });
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), amount: 3000, createdAt: new Date("2024-03-01T00:00:00Z") });
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), amount: 2000, createdAt: new Date("2024-02-01T00:00:00Z") });

      const firstPage = await stripeTransactionRepository.findByOwner({ owner: { userId: user.id }, limit: 2, offset: 0 });
      const secondPage = await stripeTransactionRepository.findByOwner({ owner: { userId: user.id }, limit: 2, offset: 2 });

      expect(firstPage.map(transaction => transaction.amount)).toEqual([3000, 2000]);
      expect(secondPage.map(transaction => transaction.amount)).toEqual([1000]);
    });

    it("returns only the requested user's transactions", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      const otherUser = await createTestUser();
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), amount: 1000 });
      await stripeTransactionRepository.create({ ...(await transactionInput(otherUser.id)), amount: 2000 });

      const result = await stripeTransactionRepository.findByOwner({ owner: { userId: user.id } });

      expect(result).toHaveLength(1);
      expect(result[0].userId).toBe(user.id);
    });

    it("reads a team's transactions with the member who made each, leaving them out of that member's own", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const { organization: team } = await seedOrganizationWithOwner();
      const user = await createTestUser();
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), amount: 1000 });
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), organizationId: team.id, amount: 2000 });

      const teamTransactions = await stripeTransactionRepository.findByOwner({ owner: { organizationId: team.id } });
      const ownTransactions = await stripeTransactionRepository.findByOwner({ owner: { userId: user.id } });

      expect(teamTransactions).toEqual([expect.objectContaining({ amount: 2000, initiatedBy: { id: user.id, username: user.username, email: user.email } })]);
      expect(ownTransactions.map(transaction => transaction.amount)).toEqual([1000]);
      expect(await stripeTransactionRepository.countByOwner({ organizationId: team.id })).toBe(1);
    });
  });

  describe("countByOwner", () => {
    it("counts all of the user's transactions when no date range is given", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)) });
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)) });

      expect(await stripeTransactionRepository.countByOwner({ userId: user.id })).toBe(2);
    });

    it("counts transactions on and within the date-range boundaries, excluding those outside", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      const startDate = new Date("2024-06-01T00:00:00Z");
      const endDate = new Date("2024-06-30T23:59:59Z");
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), createdAt: startDate });
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), createdAt: new Date("2024-06-15T12:00:00Z") });
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), createdAt: endDate });
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), createdAt: new Date("2024-05-31T23:59:59Z") });
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), createdAt: new Date("2024-07-01T00:00:00Z") });

      expect(await stripeTransactionRepository.countByOwner({ userId: user.id }, { startDate, endDate })).toBe(3);
    });
  });

  describe("hasCompletedPaidTransactionBefore", () => {
    const earlier = new Date("2026-01-01T00:00:00Z");
    const current = new Date("2026-02-01T00:00:00Z");
    const later = new Date("2026-03-01T00:00:00Z");

    it.each([
      { status: "succeeded" as const, expected: true },
      { status: "refunded" as const, expected: true },
      { status: "created" as const, expected: false },
      { status: "failed" as const, expected: false },
      { status: "canceled" as const, expected: false }
    ])("answers $expected when an earlier payment_intent is $status", async ({ status, expected }) => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), status, createdAt: earlier });
      const transaction = await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), createdAt: current });

      await expect(stripeTransactionRepository.hasCompletedPaidTransactionBefore(transaction.id)).resolves.toBe(expected);
    });

    it("answers false for a first purchase, which is not its own predecessor", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      const transaction = await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), createdAt: current });

      await expect(stripeTransactionRepository.hasCompletedPaidTransactionBefore(transaction.id)).resolves.toBe(false);
    });

    it("ignores a purchase made after the given transaction", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      const transaction = await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), createdAt: current });
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), createdAt: later });

      await expect(stripeTransactionRepository.hasCompletedPaidTransactionBefore(transaction.id)).resolves.toBe(false);
    });

    it.each([["manual_credit" as const], ["coupon_claim" as const]])("does not count an earlier %s as a purchase", async type => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), type, createdAt: earlier });
      const transaction = await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), createdAt: current });

      await expect(stripeTransactionRepository.hasCompletedPaidTransactionBefore(transaction.id)).resolves.toBe(false);
    });

    it("does not count another user's earlier purchase", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      const otherUser = await createTestUser();
      await stripeTransactionRepository.create({ ...(await transactionInput(otherUser.id)), createdAt: earlier });
      const transaction = await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), createdAt: current });

      await expect(stripeTransactionRepository.hasCompletedPaidTransactionBefore(transaction.id)).resolves.toBe(false);
    });

    it("answers false for an unknown transaction", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), createdAt: earlier });

      await expect(stripeTransactionRepository.hasCompletedPaidTransactionBefore(faker.string.uuid())).resolves.toBe(false);
    });
  });

  describe("createAffiliateCommission", () => {
    it("creates a held usd commission row for the affiliate on the source payment", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      const sourcePayment = await createTestTransaction();

      const commission = await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
        amount: 500,
        sourceTransactionId: sourcePayment.id
      });

      expect(commission).toMatchObject({
        userId: affiliate.id,
        type: "affiliate_commission",
        status: "pending",
        currency: "usd",
        description: "Affiliate commission",
        amount: 500,
        amountRefunded: 0,
        sourceTransactionId: sourcePayment.id,
        affiliateBonus: false
      });
    });

    it("records a first-payment bonus in the bonus lane", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      const sourcePayment = await createTestTransaction();

      const bonus = await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
        amount: 500,
        sourceTransactionId: sourcePayment.id,
        affiliateBonus: true
      });

      expect(bonus).toMatchObject({
        type: "affiliate_commission",
        status: "pending",
        description: "Affiliate first-payment bonus",
        amount: 500,
        sourceTransactionId: sourcePayment.id,
        affiliateBonus: true
      });
    });

    it("keeps a bonus and a percentage commission open side by side for one source payment", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      const sourcePayment = await createTestTransaction();
      const organizationId = await seedPersonalOrganizationIdOf(affiliate.id);
      const commission = await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId,
        amount: 150,
        sourceTransactionId: sourcePayment.id
      });

      const bonus = await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId,
        amount: 500,
        sourceTransactionId: sourcePayment.id,
        affiliateBonus: true
      });

      expect([commission, bonus]).toMatchObject([
        { status: "pending", affiliateBonus: false },
        { status: "pending", affiliateBonus: true }
      ]);
    });

    it("rejects a second open bonus for the same source transaction", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      const sourcePayment = await createTestTransaction();
      const organizationId = await seedPersonalOrganizationIdOf(affiliate.id);
      await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId,
        amount: 500,
        sourceTransactionId: sourcePayment.id,
        affiliateBonus: true
      });

      const error = await stripeTransactionRepository
        .createAffiliateCommission({
          userId: affiliate.id,
          organizationId,
          amount: 500,
          sourceTransactionId: sourcePayment.id,
          affiliateBonus: true
        })
        .catch((caught: unknown) => caught);

      expect(getPostgresError(error)).toMatchObject({ code: "23505", constraint_name: "stripe_transactions_source_transaction_id_unique" });
    });

    it("records the part of the commission already taken back when the source payment was partly refunded", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      const sourcePayment = await createTestTransaction();

      const commission = await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
        amount: 500,
        amountRefunded: 200,
        sourceTransactionId: sourcePayment.id
      });

      expect(commission).toMatchObject({ status: "pending", amount: 500, amountRefunded: 200 });
    });

    it("rejects a second commission for the same source transaction", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      const sourcePayment = await createTestTransaction();
      await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
        amount: 500,
        sourceTransactionId: sourcePayment.id
      });

      await expect(
        stripeTransactionRepository.createAffiliateCommission({
          userId: affiliate.id,
          organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
          amount: 500,
          sourceTransactionId: sourcePayment.id
        })
      ).rejects.toThrow();
    });

    it.each(["succeeded", "canceled"] as const)("rejects a second commission for a source transaction whose first one is %s", async status => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      const sourcePayment = await createTestTransaction();
      const first = await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
        amount: 500,
        sourceTransactionId: sourcePayment.id
      });
      await stripeTransactionRepository.updateById(first.id, { status });

      await expect(
        stripeTransactionRepository.createAffiliateCommission({
          userId: affiliate.id,
          organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
          amount: 500,
          sourceTransactionId: sourcePayment.id
        })
      ).rejects.toThrow();
    });

    it("accepts a new commission for a source transaction whose earlier one was taken back in full", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      const sourcePayment = await createTestTransaction();
      const first = await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
        amount: 500,
        sourceTransactionId: sourcePayment.id
      });
      await stripeTransactionRepository.updateById(first.id, { status: "refunded", amountRefunded: 500 });

      const second = await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
        amount: 500,
        sourceTransactionId: sourcePayment.id
      });

      expect(second).toMatchObject({ status: "pending", amount: 500, sourceTransactionId: sourcePayment.id });
      expect(second.id).not.toBe(first.id);
    });

    it("dates the commission as asked, and like any other transaction otherwise", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      const createdAt = new Date("2026-01-15T10:00:00.000Z");
      const sourcePayment = await createTestTransaction();

      const backdated = await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
        amount: 500,
        sourceTransactionId: (await createTestTransaction()).id,
        createdAt
      });
      const dated = await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
        amount: 500,
        sourceTransactionId: sourcePayment.id
      });

      expect(backdated.createdAt).toEqual(createdAt);
      expect(dated.createdAt.getTime()).toBeGreaterThanOrEqual(sourcePayment.createdAt.getTime());
    });

    it("survives deleting the referred user, with its source transaction id severed to null", async () => {
      const { stripeTransactionRepository, userRepository, createTestUser } = setup();
      const affiliate = await createTestUser();
      const referredUser = await createTestUser();
      const sourcePayment = await stripeTransactionRepository.create({
        userId: referredUser.id,
        organizationId: await seedPersonalOrganizationIdOf(referredUser.id),
        type: "payment_intent",
        status: "succeeded",
        amount: 10000,
        currency: "usd"
      });
      const commission = await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
        amount: 500,
        sourceTransactionId: sourcePayment.id
      });

      await userRepository.deleteById(referredUser.id);

      await expect(stripeTransactionRepository.findById(commission.id)).resolves.toMatchObject({
        userId: affiliate.id,
        sourceTransactionId: null
      });
    });
  });

  describe("createAffiliateCommission (source charge)", () => {
    it("keeps the charge the commission was earned on, and no charge when the payment has none", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      const stripeChargeId = `ch_${faker.string.alphanumeric(24)}`;
      const sourcePayment = await createTestTransaction({ stripeChargeId });
      const otherPayment = await createTestTransaction();

      const withCharge = await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
        amount: 500,
        sourceTransactionId: sourcePayment.id,
        sourceStripeChargeId: stripeChargeId
      });
      const withoutCharge = await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
        amount: 500,
        sourceTransactionId: otherPayment.id
      });

      expect(withCharge.sourceStripeChargeId).toBe(stripeChargeId);
      expect(withoutCharge.sourceStripeChargeId).toBeNull();
    });
  });

  describe("findAffiliateCommissionBySource", () => {
    it("finds the commission row created for the given source transaction", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      const sourcePayment = await createTestTransaction();
      const created = await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
        amount: 500,
        sourceTransactionId: sourcePayment.id
      });

      const found = await stripeTransactionRepository.findAffiliateCommissionBySource(sourcePayment.id, { bonus: false });

      expect(found?.id).toBe(created.id);
    });

    it("returns undefined when no commission was created for the source transaction", async () => {
      const { stripeTransactionRepository, createTestTransaction } = setup();
      const sourcePayment = await createTestTransaction();

      const found = await stripeTransactionRepository.findAffiliateCommissionBySource(sourcePayment.id, { bonus: false });

      expect(found).toBeUndefined();
    });

    it("finds only the row of the asked lane when a bonus sits next to the percentage commission", async () => {
      const { stripeTransactionRepository, createTestTransaction, createCommissionAndBonus } = setup();
      const sourcePayment = await createTestTransaction();
      const { commission, bonus } = await createCommissionAndBonus(sourcePayment.id);

      const foundCommission = await stripeTransactionRepository.findAffiliateCommissionBySource(sourcePayment.id, { bonus: false });
      const foundBonus = await stripeTransactionRepository.findAffiliateCommissionBySource(sourcePayment.id, { bonus: true });

      expect(foundCommission?.id).toBe(commission.id);
      expect(foundBonus?.id).toBe(bonus.id);
    });

    it("returns undefined for the bonus lane when only the percentage commission exists", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      const sourcePayment = await createTestTransaction();
      await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
        amount: 500,
        sourceTransactionId: sourcePayment.id
      });

      const found = await stripeTransactionRepository.findAffiliateCommissionBySource(sourcePayment.id, { bonus: true });

      expect(found).toBeUndefined();
    });

    it("finds the commission still open ahead of one taken back in full, whichever was touched last", async () => {
      const { stripeTransactionRepository, createTestTransaction, createCommissionTakenBackInFull } = setup();
      const sourcePayment = await createTestTransaction();
      const takenBack = await createCommissionTakenBackInFull(sourcePayment.id);
      const open = await stripeTransactionRepository.createAffiliateCommission({
        userId: takenBack.userId!,
        organizationId: takenBack.organizationId!,
        amount: 500,
        sourceTransactionId: sourcePayment.id
      });
      await stripeTransactionRepository.updateById(takenBack.id, { description: "Touched last" });

      const found = await stripeTransactionRepository.findAffiliateCommissionBySource(sourcePayment.id, { bonus: false });

      expect(found?.id).toBe(open.id);
    });

    it("finds the last commission touched when each was taken back in full", async () => {
      const { stripeTransactionRepository, createTestTransaction, createCommissionTakenBackInFull } = setup();
      const sourcePayment = await createTestTransaction();
      await createCommissionTakenBackInFull(sourcePayment.id);
      const latest = await createCommissionTakenBackInFull(sourcePayment.id);

      const found = await stripeTransactionRepository.findAffiliateCommissionBySource(sourcePayment.id, { bonus: false });

      expect(found?.id).toBe(latest.id);
    });
  });

  describe("findAffiliateCommissionBySourceAndLock", () => {
    it("finds the commission still open ahead of one taken back in full, whichever was touched last", async () => {
      const { stripeTransactionRepository, createTestTransaction, createCommissionTakenBackInFull } = setup();
      const sourcePayment = await createTestTransaction();
      const takenBack = await createCommissionTakenBackInFull(sourcePayment.id);
      const open = await stripeTransactionRepository.createAffiliateCommission({
        userId: takenBack.userId!,
        organizationId: takenBack.organizationId!,
        amount: 500,
        sourceTransactionId: sourcePayment.id
      });
      await stripeTransactionRepository.updateById(takenBack.id, { description: "Touched last" });

      const found = await container
        .resolve(TxService)
        .transaction(async () => stripeTransactionRepository.findAffiliateCommissionBySourceAndLock(sourcePayment.id, { bonus: false }));

      expect(found?.id).toBe(open.id);
    });

    it("finds the last commission touched when each was taken back in full", async () => {
      const { stripeTransactionRepository, createTestTransaction, createCommissionTakenBackInFull } = setup();
      const sourcePayment = await createTestTransaction();
      await createCommissionTakenBackInFull(sourcePayment.id);
      const latest = await createCommissionTakenBackInFull(sourcePayment.id);

      const found = await container
        .resolve(TxService)
        .transaction(async () => stripeTransactionRepository.findAffiliateCommissionBySourceAndLock(sourcePayment.id, { bonus: false }));

      expect(found?.id).toBe(latest.id);
    });

    it("finds the commission row inside a transaction", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      const sourcePayment = await createTestTransaction();
      const created = await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
        amount: 500,
        sourceTransactionId: sourcePayment.id
      });
      const txService = container.resolve(TxService);

      const found = await txService.transaction(async () =>
        stripeTransactionRepository.findAffiliateCommissionBySourceAndLock(sourcePayment.id, { bonus: false })
      );

      expect(found?.id).toBe(created.id);
    });

    it("finds only the row of the asked lane when a bonus sits next to the percentage commission", async () => {
      const { stripeTransactionRepository, txService, createTestTransaction, createCommissionAndBonus } = setup();
      const sourcePayment = await createTestTransaction();
      const { commission, bonus } = await createCommissionAndBonus(sourcePayment.id);

      const [foundCommission, foundBonus] = await txService.transaction(async () => [
        await stripeTransactionRepository.findAffiliateCommissionBySourceAndLock(sourcePayment.id, { bonus: false }),
        await stripeTransactionRepository.findAffiliateCommissionBySourceAndLock(sourcePayment.id, { bonus: true })
      ]);

      expect(foundCommission?.id).toBe(commission.id);
      expect(foundBonus?.id).toBe(bonus.id);
    });

    it("returns undefined outside of a transaction", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      const sourcePayment = await createTestTransaction();
      await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
        amount: 500,
        sourceTransactionId: sourcePayment.id
      });

      const found = await stripeTransactionRepository.findAffiliateCommissionBySourceAndLock(sourcePayment.id, { bonus: false });

      expect(found).toBeUndefined();
    });

    it("lets another connection record a refund debit for the commission while it is locked", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      const sourcePayment = await createTestTransaction();
      const commission = await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
        amount: 500,
        sourceTransactionId: sourcePayment.id
      });
      const refundDebitRepository = container.resolve(RefundDebitRepository);

      await container.resolve(TxService).transaction(async () => {
        await stripeTransactionRepository.findAffiliateCommissionBySourceAndLock(sourcePayment.id, { bonus: false });
        await refundDebitRepository.createPending({ transactionId: commission.id, amountRefunded: 200, address: createAkashAddress(), amount: 200 });
      });

      await expect(refundDebitRepository.findRefundedBeyond(commission.id, 0)).resolves.toMatchObject([{ transactionId: commission.id, amountRefunded: 200 }]);
    });

    it("lets another connection record a payment credit for the commission while it is locked", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      const sourcePayment = await createTestTransaction();
      const commission = await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
        amount: 500,
        sourceTransactionId: sourcePayment.id
      });

      const credit = await container.resolve(TxService).transaction(async () => {
        await stripeTransactionRepository.findAffiliateCommissionBySourceAndLock(sourcePayment.id, { bonus: false });
        return await seedPaymentCredit({ transactionId: commission.id });
      });

      expect(credit).toMatchObject({ transactionId: commission.id, status: "landed" });
    });
  });

  describe("findAffiliateCommissionsOfDeletedPaymentAndLock", () => {
    it("finds the commissions earned on a charge whose payment row is gone, oldest first", async () => {
      const { stripeTransactionRepository, userRepository, txService, createTestUser, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      const payer = await createTestUser();
      const stripeChargeId = `ch_${faker.string.alphanumeric(24)}`;
      const sourcePayment = await createTestTransaction({ userId: payer.id, stripeChargeId });
      const earlier = await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
        amount: 500,
        sourceTransactionId: sourcePayment.id,
        sourceStripeChargeId: stripeChargeId,
        createdAt: new Date("2026-02-01T00:00:00Z")
      });
      await stripeTransactionRepository.updateById(earlier.id, { status: "refunded", amountRefunded: 500 });
      const later = await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
        amount: 500,
        sourceTransactionId: sourcePayment.id,
        sourceStripeChargeId: stripeChargeId,
        createdAt: new Date("2026-03-01T00:00:00Z")
      });
      await userRepository.deleteById(payer.id);

      const found = await txService.transaction(async () => stripeTransactionRepository.findAffiliateCommissionsOfDeletedPaymentAndLock(stripeChargeId));

      expect(found.map(commission => commission.id)).toEqual([earlier.id, later.id]);
      expect(found[1]).toMatchObject({ sourceTransactionId: null, sourceStripeChargeId: stripeChargeId, amount: 500 });
    });

    it("leaves out the commission of a payment that still exists", async () => {
      const { stripeTransactionRepository, txService, createTestUser, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      const stripeChargeId = `ch_${faker.string.alphanumeric(24)}`;
      const sourcePayment = await createTestTransaction({ stripeChargeId });
      await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
        amount: 500,
        sourceTransactionId: sourcePayment.id,
        sourceStripeChargeId: stripeChargeId
      });

      const found = await txService.transaction(async () => stripeTransactionRepository.findAffiliateCommissionsOfDeletedPaymentAndLock(stripeChargeId));

      expect(found).toEqual([]);
    });

    it("leaves out commissions earned on another charge and rows that are not commissions", async () => {
      const { stripeTransactionRepository, txService, createTestUser, createTestCommission } = setup();
      const affiliate = await createTestUser();
      const stripeChargeId = `ch_${faker.string.alphanumeric(24)}`;
      const commission = await createTestCommission(affiliate.id, { sourceStripeChargeId: stripeChargeId });
      await createTestCommission(affiliate.id, { sourceStripeChargeId: `ch_${faker.string.alphanumeric(24)}` });
      await createTestCommission(affiliate.id, { type: "manual_credit", sourceStripeChargeId: stripeChargeId });

      const found = await txService.transaction(async () => stripeTransactionRepository.findAffiliateCommissionsOfDeletedPaymentAndLock(stripeChargeId));

      expect(found.map(row => row.id)).toEqual([commission.id]);
    });

    it("returns nothing outside of a transaction", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission } = setup();
      const affiliate = await createTestUser();
      const stripeChargeId = `ch_${faker.string.alphanumeric(24)}`;
      await createTestCommission(affiliate.id, { sourceStripeChargeId: stripeChargeId });

      const found = await stripeTransactionRepository.findAffiliateCommissionsOfDeletedPaymentAndLock(stripeChargeId);

      expect(found).toEqual([]);
    });

    it("lets another connection record a refund debit for a commission while it is locked", async () => {
      const { stripeTransactionRepository, txService, createTestUser, createTestCommission } = setup();
      const affiliate = await createTestUser();
      const stripeChargeId = `ch_${faker.string.alphanumeric(24)}`;
      const commission = await createTestCommission(affiliate.id, { sourceStripeChargeId: stripeChargeId });
      const refundDebitRepository = container.resolve(RefundDebitRepository);

      await txService.transaction(async () => {
        await stripeTransactionRepository.findAffiliateCommissionsOfDeletedPaymentAndLock(stripeChargeId);
        await refundDebitRepository.createPending({ transactionId: commission.id, amountRefunded: 200, address: createAkashAddress(), amount: 200 });
      });

      await expect(refundDebitRepository.findRefundedBeyond(commission.id, 0)).resolves.toMatchObject([{ transactionId: commission.id, amountRefunded: 200 }]);
    });
  });

  describe("sumAffiliateCommissionNet", () => {
    it("sums the net (amount minus amountRefunded) of the user's commission rows", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission } = setup();
      const affiliate = await createTestUser();
      await createTestCommission(affiliate.id, { amount: 500, amountRefunded: 100 });
      await createTestCommission(affiliate.id, { amount: 300, amountRefunded: 0 });

      await expect(stripeTransactionRepository.sumAffiliateCommissionNet(affiliate.id)).resolves.toBe(700);
    });

    it("counts commission still on hold net of refunds during the hold, and leaves out canceled commission", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission } = setup();
      const affiliate = await createTestUser();
      await createTestCommission(affiliate.id, { amount: 500, amountRefunded: 100, status: "pending" });
      await createTestCommission(affiliate.id, { amount: 400, amountRefunded: 400, status: "canceled" });
      await createTestCommission(affiliate.id, { amount: 250, amountRefunded: 0, status: "canceled" });
      await createTestCommission(affiliate.id, { amount: 300, amountRefunded: 100, status: "refunded" });

      await expect(stripeTransactionRepository.sumAffiliateCommissionNet(affiliate.id)).resolves.toBe(600);
    });

    it("counts a commission held this month toward this month", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission } = setup();
      const affiliate = await createTestUser();
      const monthStart = new Date("2024-06-01T00:00:00Z");
      await createTestCommission(affiliate.id, { amount: 500, status: "pending", createdAt: new Date("2024-06-10T00:00:00Z") });

      await expect(stripeTransactionRepository.sumAffiliateCommissionNet(affiliate.id, monthStart)).resolves.toBe(500);
    });

    it("returns 0 when the user has no commission rows", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const affiliate = await createTestUser();

      await expect(stripeTransactionRepository.sumAffiliateCommissionNet(affiliate.id)).resolves.toBe(0);
    });

    it("excludes another user's commissions", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission } = setup();
      const affiliate = await createTestUser();
      const otherAffiliate = await createTestUser();
      await createTestCommission(otherAffiliate.id, { amount: 500 });

      await expect(stripeTransactionRepository.sumAffiliateCommissionNet(affiliate.id)).resolves.toBe(0);
    });

    it("excludes a non-commission transaction of the same user", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      await createTestTransaction({ userId: affiliate.id, amount: 10000 });

      await expect(stripeTransactionRepository.sumAffiliateCommissionNet(affiliate.id)).resolves.toBe(0);
    });

    it("counts only commissions on or after the given boundary", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission } = setup();
      const affiliate = await createTestUser();
      const monthStart = new Date("2024-06-01T00:00:00Z");
      await createTestCommission(affiliate.id, { amount: 500, createdAt: new Date("2024-05-31T23:59:59Z") });
      await createTestCommission(affiliate.id, { amount: 300, createdAt: monthStart });
      await createTestCommission(affiliate.id, { amount: 200, createdAt: new Date("2024-06-15T00:00:00Z") });

      await expect(stripeTransactionRepository.sumAffiliateCommissionNet(affiliate.id, monthStart)).resolves.toBe(500);
    });

    it("sums the commissions filed under the affiliate's personal organization while one of their teams is active", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission } = setup();
      const affiliate = await createTestUser();
      const personalOrganization = await seedOrganization({ type: "personal", createdByUserId: affiliate.id });
      const { organization: team } = await seedOrganizationWithOwner();
      await createTestCommission(affiliate.id, { amount: 500, organizationId: personalOrganization.id });

      await expect(
        inOrganization({ user: affiliate, organizationId: team.id }, () => stripeTransactionRepository.sumAffiliateCommissionNet(affiliate.id))
      ).resolves.toBe(500);
    });
  });

  describe("countAffiliateBonusesSince", () => {
    it("counts the affiliate's bonuses of every status, canceled ones included", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission } = setup();
      const affiliate = await createTestUser();
      const since = new Date("2024-06-01T00:00:00Z");
      await createTestCommission(affiliate.id, { affiliateBonus: true, status: "pending", createdAt: new Date("2024-06-02T00:00:00Z") });
      await createTestCommission(affiliate.id, { affiliateBonus: true, status: "canceled", createdAt: new Date("2024-06-03T00:00:00Z") });
      await createTestCommission(affiliate.id, { affiliateBonus: true, status: "refunded", createdAt: new Date("2024-06-04T00:00:00Z") });

      await expect(stripeTransactionRepository.countAffiliateBonusesSince(affiliate.id, since)).resolves.toBe(3);
    });

    it("counts a bonus re-held for a dispute once, together with the row it replaced", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      const sourcePayment = await createTestTransaction();
      const since = new Date("2024-06-01T00:00:00Z");
      const grantedAt = new Date("2024-06-02T00:00:00Z");
      await createTestCommission(affiliate.id, { affiliateBonus: true, status: "refunded", sourceTransactionId: sourcePayment.id, createdAt: grantedAt });
      await createTestCommission(affiliate.id, { affiliateBonus: true, status: "pending", sourceTransactionId: sourcePayment.id, createdAt: grantedAt });

      await expect(stripeTransactionRepository.countAffiliateBonusesSince(affiliate.id, since)).resolves.toBe(1);
    });

    it("counts the bonuses of a deleted payment once by the charge they were earned on", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission } = setup();
      const affiliate = await createTestUser();
      const since = new Date("2024-06-01T00:00:00Z");
      const sourceStripeChargeId = `ch_${faker.string.alphanumeric(24)}`;
      await createTestCommission(affiliate.id, { affiliateBonus: true, status: "refunded", sourceStripeChargeId, createdAt: new Date("2024-06-02T00:00:00Z") });
      await createTestCommission(affiliate.id, { affiliateBonus: true, status: "pending", sourceStripeChargeId, createdAt: new Date("2024-06-02T00:00:00Z") });
      await createTestCommission(affiliate.id, {
        affiliateBonus: true,
        sourceStripeChargeId: `ch_${faker.string.alphanumeric(24)}`,
        createdAt: new Date("2024-06-03T00:00:00Z")
      });

      await expect(stripeTransactionRepository.countAffiliateBonusesSince(affiliate.id, since)).resolves.toBe(2);
    });

    it("ignores percentage commissions and other transactions of the affiliate", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      const since = new Date("2024-06-01T00:00:00Z");
      await createTestCommission(affiliate.id, { affiliateBonus: false, createdAt: new Date("2024-06-02T00:00:00Z") });
      await createTestTransaction({ userId: affiliate.id, affiliateBonus: true, createdAt: new Date("2024-06-02T00:00:00Z") });

      await expect(stripeTransactionRepository.countAffiliateBonusesSince(affiliate.id, since)).resolves.toBe(0);
    });

    it("counts only bonuses on or after the given boundary", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission } = setup();
      const affiliate = await createTestUser();
      const since = new Date("2024-06-01T00:00:00Z");
      await createTestCommission(affiliate.id, { affiliateBonus: true, createdAt: new Date("2024-05-31T23:59:59Z") });
      await createTestCommission(affiliate.id, { affiliateBonus: true, createdAt: since });

      await expect(stripeTransactionRepository.countAffiliateBonusesSince(affiliate.id, since)).resolves.toBe(1);
    });

    it("excludes another affiliate's bonuses", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission } = setup();
      const affiliate = await createTestUser();
      const otherAffiliate = await createTestUser();
      const since = new Date("2024-06-01T00:00:00Z");
      await createTestCommission(otherAffiliate.id, { affiliateBonus: true, createdAt: new Date("2024-06-02T00:00:00Z") });

      await expect(stripeTransactionRepository.countAffiliateBonusesSince(affiliate.id, since)).resolves.toBe(0);
    });

    it("counts the bonuses filed under the affiliate's personal organization while one of their teams is active", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission } = setup();
      const affiliate = await createTestUser();
      const personalOrganization = await seedOrganization({ type: "personal", createdByUserId: affiliate.id });
      const { organization: team } = await seedOrganizationWithOwner();
      const since = new Date("2024-06-01T00:00:00Z");
      await createTestCommission(affiliate.id, { affiliateBonus: true, organizationId: personalOrganization.id, createdAt: new Date("2024-06-02T00:00:00Z") });

      await expect(
        inOrganization({ user: affiliate, organizationId: team.id }, () => stripeTransactionRepository.countAffiliateBonusesSince(affiliate.id, since))
      ).resolves.toBe(1);
    });
  });

  describe("findAffiliateCommissions", () => {
    it("tells the first-payment bonus apart from the percentage commission", async () => {
      const { stripeTransactionRepository, createTestTransaction, createCommissionAndBonus } = setup();
      const sourcePayment = await createTestTransaction();
      const { commission, bonus } = await createCommissionAndBonus(sourcePayment.id);

      const result = await stripeTransactionRepository.findAffiliateCommissions(commission.userId!);

      expect(result).toHaveLength(2);
      expect(result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: commission.id, affiliateBonus: false }),
          expect.objectContaining({ id: bonus.id, affiliateBonus: true })
        ])
      );
    });

    it("returns the user's commissions newest first", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission } = setup();
      const affiliate = await createTestUser();
      const older = await createTestCommission(affiliate.id, { createdAt: new Date("2024-01-01T00:00:00Z") });
      const newer = await createTestCommission(affiliate.id, { createdAt: new Date("2024-02-01T00:00:00Z") });

      const result = await stripeTransactionRepository.findAffiliateCommissions(affiliate.id);

      expect(result.map(commission => commission.id)).toEqual([newer.id, older.id]);
    });

    it("limits the number of rows returned", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission } = setup();
      const affiliate = await createTestUser();
      await createTestCommission(affiliate.id, { createdAt: new Date("2024-01-01T00:00:00Z") });
      const newest = await createTestCommission(affiliate.id, { createdAt: new Date("2024-02-01T00:00:00Z") });

      const result = await stripeTransactionRepository.findAffiliateCommissions(affiliate.id, 1);

      expect(result.map(commission => commission.id)).toEqual([newest.id]);
    });

    it("excludes another user's commissions and the user's non-commission transactions", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      const otherAffiliate = await createTestUser();
      await createTestCommission(otherAffiliate.id);
      await createTestTransaction({ userId: affiliate.id });

      await expect(stripeTransactionRepository.findAffiliateCommissions(affiliate.id)).resolves.toEqual([]);
    });

    it("lists the commissions filed under the affiliate's personal organization while one of their teams is active", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission } = setup();
      const affiliate = await createTestUser();
      const personalOrganization = await seedOrganization({ type: "personal", createdByUserId: affiliate.id });
      const { organization: team } = await seedOrganizationWithOwner();
      const commission = await createTestCommission(affiliate.id, { organizationId: personalOrganization.id });

      const result = await inOrganization({ user: affiliate, organizationId: team.id }, () =>
        stripeTransactionRepository.findAffiliateCommissions(affiliate.id)
      );

      expect(result.map(row => row.id)).toEqual([commission.id]);
    });

    it("returns when the release credit landed and the amount of the card payment the commission was earned on", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      const payment = await createTestTransaction({ amount: 20000 });
      const commission = await createTestCommission(affiliate.id, { sourceTransactionId: payment.id });
      const credit = await seedPaymentCredit({ transactionId: commission.id, status: "landed" });

      const [result] = await stripeTransactionRepository.findAffiliateCommissions(affiliate.id);

      expect(result).toMatchObject({ id: commission.id, creditedAt: credit.createdAt, paymentAmount: 20000 });
    });

    it("leaves the credit date and payment amount empty without a landed credit or a source payment", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission } = setup();
      const affiliate = await createTestUser();
      const commission = await createTestCommission(affiliate.id, { status: "pending" });
      await seedPaymentCredit({ transactionId: commission.id, status: "pending" });

      const [result] = await stripeTransactionRepository.findAffiliateCommissions(affiliate.id);

      expect(result).toMatchObject({ id: commission.id, creditedAt: null, paymentAmount: null });
    });
  });

  describe("sumCreditedAffiliateCommissionNet", () => {
    it("sums the net of the user's credited and reversed commissions, leaving out held and canceled ones", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission, createTestTransaction } = setup();
      const affiliate = await createTestUser();
      await createTestCommission(affiliate.id, { amount: 500, amountRefunded: 100, status: "succeeded" });
      await createTestCommission(affiliate.id, { amount: 300, amountRefunded: 100, status: "refunded" });
      await createTestCommission(affiliate.id, { amount: 700, status: "pending" });
      await createTestCommission(affiliate.id, { amount: 900, status: "canceled" });
      await createTestCommission((await createTestUser()).id, { amount: 400 });
      await createTestTransaction({ userId: affiliate.id, amount: 10000 });

      await expect(stripeTransactionRepository.sumCreditedAffiliateCommissionNet(affiliate.id)).resolves.toBe(600);
    });

    it("sums the commissions filed under the affiliate's personal organization while one of their teams is active", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission } = setup();
      const affiliate = await createTestUser();
      const personalOrganization = await seedOrganization({ type: "personal", createdByUserId: affiliate.id });
      const { organization: team } = await seedOrganizationWithOwner();
      await createTestCommission(affiliate.id, { amount: 500, organizationId: personalOrganization.id });

      await expect(
        inOrganization({ user: affiliate, organizationId: team.id }, () => stripeTransactionRepository.sumCreditedAffiliateCommissionNet(affiliate.id))
      ).resolves.toBe(500);
    });
  });

  describe("findHeldAffiliateCommissions", () => {
    it("returns only the user's held commissions, oldest first", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission } = setup();
      const affiliate = await createTestUser();
      const newer = await createTestCommission(affiliate.id, { status: "pending", createdAt: new Date("2024-02-01T00:00:00Z") });
      const older = await createTestCommission(affiliate.id, { status: "pending", createdAt: new Date("2024-01-01T00:00:00Z") });
      await createTestCommission(affiliate.id, { status: "succeeded" });
      await createTestCommission(affiliate.id, { status: "canceled" });
      await createTestCommission((await createTestUser()).id, { status: "pending" });

      const result = await stripeTransactionRepository.findHeldAffiliateCommissions(affiliate.id);

      expect(result.map(row => row.id)).toEqual([older.id, newer.id]);
    });

    it("lists the held commissions filed under the affiliate's personal organization while one of their teams is active", async () => {
      const { stripeTransactionRepository, createTestUser, createTestCommission } = setup();
      const affiliate = await createTestUser();
      const personalOrganization = await seedOrganization({ type: "personal", createdByUserId: affiliate.id });
      const { organization: team } = await seedOrganizationWithOwner();
      const commission = await createTestCommission(affiliate.id, { status: "pending", organizationId: personalOrganization.id });

      const result = await inOrganization({ user: affiliate, organizationId: team.id }, () =>
        stripeTransactionRepository.findHeldAffiliateCommissions(affiliate.id)
      );

      expect(result.map(row => row.id)).toEqual([commission.id]);
    });
  });

  let cleanup: () => Promise<void>;
  afterEach(async () => {
    await cleanup?.();
  });

  async function transactionInput(userId: string): Promise<StripeTransactionInput> {
    return {
      userId,
      organizationId: await seedPersonalOrganizationIdOf(userId),
      type: "payment_intent",
      status: "succeeded",
      amount: faker.number.int({ min: 1000, max: 100000 }),
      currency: "usd"
    };
  }

  describe("findCouponClaims", () => {
    it("finds the person's claims of the coupon whichever payer they were made for, their own included", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const { organization: team } = await seedOrganizationWithOwner();
      const user = await createTestUser();
      const ownClaim = await stripeTransactionRepository.create({
        userId: user.id,
        organizationId: await seedPersonalOrganizationIdOf(user.id),
        type: "coupon_claim",
        status: "succeeded",
        amount: 1000,
        stripeCouponId: "coupon_1"
      });
      const teamClaim = await stripeTransactionRepository.create({
        userId: user.id,
        organizationId: team.id,
        type: "coupon_claim",
        status: "pending",
        amount: 1000,
        stripeCouponId: "coupon_1"
      });

      const claims = await stripeTransactionRepository.findCouponClaims({ userId: user.id, couponId: "coupon_1" });

      expect(claims).toHaveLength(2);
      expect(claims).toEqual(
        expect.arrayContaining([
          { id: ownClaim.id, status: "succeeded", stripeInvoiceId: null, isStale: false },
          { id: teamClaim.id, status: "pending", stripeInvoiceId: null, isStale: false }
        ])
      );
    });

    it("drops a claim left pending for more than an hour without an invoice", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      await insertStaleClaim({ userId: user.id, stripeInvoiceId: null });

      expect(await stripeTransactionRepository.findCouponClaims({ userId: user.id, couponId: "coupon_1" })).toEqual([]);
    });

    it("keeps a claim left pending for more than an hour with an invoice, marked stale", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      const invoiceId = `in_${faker.string.alphanumeric(14)}`;
      await insertStaleClaim({ userId: user.id, stripeInvoiceId: invoiceId });

      expect(await stripeTransactionRepository.findCouponClaims({ userId: user.id, couponId: "coupon_1" })).toEqual([
        expect.objectContaining({ status: "pending", stripeInvoiceId: invoiceId, isStale: true })
      ]);
    });

    it("ignores another coupon, another person and a claim that never went through", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const [user, otherUser] = await Promise.all([createTestUser(), createTestUser()]);
      await stripeTransactionRepository.create({
        userId: user.id,
        organizationId: await seedPersonalOrganizationIdOf(user.id),
        type: "coupon_claim",
        status: "succeeded",
        amount: 1000,
        stripeCouponId: "coupon_2"
      });
      await stripeTransactionRepository.create({
        userId: otherUser.id,
        organizationId: await seedPersonalOrganizationIdOf(otherUser.id),
        type: "coupon_claim",
        status: "succeeded",
        amount: 1000,
        stripeCouponId: "coupon_1"
      });
      await stripeTransactionRepository.create({
        userId: user.id,
        organizationId: await seedPersonalOrganizationIdOf(user.id),
        type: "coupon_claim",
        status: "failed",
        amount: 1000,
        stripeCouponId: "coupon_1"
      });

      expect(await stripeTransactionRepository.findCouponClaims({ userId: user.id, couponId: "coupon_1" })).toEqual([]);
    });

    async function insertStaleClaim(input: { userId: string; stripeInvoiceId: string | null }) {
      await container
        .resolve<ApiPgDatabase>(POSTGRES_DB)
        .insert(resolveTable("StripeTransactions"))
        .values({
          ...input,
          organizationId: await seedPersonalOrganizationIdOf(input.userId),
          type: "coupon_claim",
          status: "pending",
          amount: 1000,
          stripeCouponId: "coupon_1",
          createdAt: sql`now() - interval '2 hours'`
        });
    }
  });

  describe("findEarliestCompletedPaidTransaction", () => {
    it.each([
      { status: "succeeded" as const, isCompleted: true },
      { status: "refunded" as const, isCompleted: true },
      { status: "created" as const, isCompleted: false },
      { status: "failed" as const, isCompleted: false }
    ])("finds a team's payment_intent in $status only when $isCompleted", async ({ status, isCompleted }) => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const { organization: team } = await seedOrganizationWithOwner();
      const user = await createTestUser();
      const purchase = await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), organizationId: team.id, status });

      const earliest = await stripeTransactionRepository.findEarliestCompletedPaidTransaction({ organizationId: team.id });

      expect(earliest?.id).toBe(isCompleted ? purchase.id : undefined);
    });

    it("finds the earliest of the owner's purchases with its time and amount, even when it was refunded", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), createdAt: new Date("2026-01-03T00:00:00Z") });
      const first = await stripeTransactionRepository.create({
        ...(await transactionInput(user.id)),
        status: "refunded",
        amount: 2000,
        amountRefunded: 2000,
        createdAt: new Date("2026-01-01T00:00:00Z")
      });
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), createdAt: new Date("2026-01-02T00:00:00Z") });

      await expect(stripeTransactionRepository.findEarliestCompletedPaidTransaction({ userId: user.id })).resolves.toEqual({
        id: first.id,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        amount: 2000
      });
    });

    it("leaves out the transaction it is told to exclude", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      const excluded = await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), createdAt: new Date("2026-01-01T00:00:00Z") });
      const next = await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), createdAt: new Date("2026-01-02T00:00:00Z") });

      const earliest = await stripeTransactionRepository.findEarliestCompletedPaidTransaction({ userId: user.id }, { excludeId: excluded.id });

      expect(earliest?.id).toBe(next.id);
    });

    it("finds nothing when the only purchase is the excluded one", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      const excluded = await stripeTransactionRepository.create(await transactionInput(user.id));

      await expect(stripeTransactionRepository.findEarliestCompletedPaidTransaction({ userId: user.id }, { excludeId: excluded.id })).resolves.toBeUndefined();
    });

    it("never counts a coupon claim", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), type: "coupon_claim" });

      await expect(stripeTransactionRepository.findEarliestCompletedPaidTransaction({ userId: user.id })).resolves.toBeUndefined();
    });

    it("keeps a member's purchase for a team apart from the member's own account and from other teams", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const [{ organization: team }, { organization: otherTeam }] = await Promise.all([seedOrganizationWithOwner(), seedOrganizationWithOwner()]);
      const user = await createTestUser();
      const purchase = await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), organizationId: team.id });

      await expect(stripeTransactionRepository.findEarliestCompletedPaidTransaction({ organizationId: team.id })).resolves.toMatchObject({ id: purchase.id });
      await expect(stripeTransactionRepository.findEarliestCompletedPaidTransaction({ organizationId: otherTeam.id })).resolves.toBeUndefined();
      await expect(stripeTransactionRepository.findEarliestCompletedPaidTransaction({ userId: user.id })).resolves.toBeUndefined();
    });
  });

  describe("hasSucceededPayment", () => {
    it.each([
      { type: "payment_intent" as const, status: "succeeded" as const, expected: true },
      { type: "payment_intent" as const, status: "refunded" as const, expected: false },
      { type: "payment_intent" as const, status: "pending" as const, expected: false },
      { type: "payment_intent" as const, status: "failed" as const, expected: false },
      { type: "coupon_claim" as const, status: "succeeded" as const, expected: false },
      { type: "manual_credit" as const, status: "succeeded" as const, expected: false },
      { type: "affiliate_commission" as const, status: "succeeded" as const, expected: false }
    ])("answers $expected for an organization whose only transaction is a $status $type", async ({ type, status, expected }) => {
      const { stripeTransactionRepository, createTestTransaction } = setup();
      const transaction = await createTestTransaction({ type, status });

      await expect(stripeTransactionRepository.hasSucceededPayment(transaction.organizationId)).resolves.toBe(expected);
    });

    it("answers false for an organization whose only payment was lost to a dispute, and true once it has an undisputed one", async () => {
      const { stripeTransactionRepository, createTestTransaction } = setup();
      const disputed = await createTestTransaction({ type: "payment_intent", status: "succeeded" });
      await stripeTransactionRepository.updateById(disputed.id, { disputeClosedAt: new Date(), disputeLostAt: new Date() });

      await expect(stripeTransactionRepository.hasSucceededPayment(disputed.organizationId)).resolves.toBe(false);

      await stripeTransactionRepository.create({
        userId: disputed.userId,
        organizationId: disputed.organizationId,
        type: "payment_intent",
        status: "succeeded",
        amount: 2000,
        currency: "usd"
      });

      await expect(stripeTransactionRepository.hasSucceededPayment(disputed.organizationId)).resolves.toBe(true);
    });

    it("answers false for an organization that paid nothing while another one did", async () => {
      const { stripeTransactionRepository, createTestTransaction, createTestUser } = setup();
      await createTestTransaction();
      const other = await createTestUser();

      await expect(stripeTransactionRepository.hasSucceededPayment(await seedPersonalOrganizationIdOf(other.id))).resolves.toBe(false);
    });
  });

  describe("sumNetCardPaymentsByOrganizations", () => {
    it("sums the succeeded card payments of every given organization net of partial refunds", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const payer = await createTestUser();
      const personalOrganizationId = await seedPersonalOrganizationIdOf(payer.id);
      const team = await seedOrganization({ type: "team", createdByUserId: payer.id });
      await createTestTransaction({ userId: payer.id, organizationId: personalOrganizationId, amount: 6000 });
      await createTestTransaction({ userId: payer.id, organizationId: team.id, amount: 5000, amountRefunded: 1500 });

      await expect(stripeTransactionRepository.sumNetCardPaymentsByOrganizations([personalOrganizationId, team.id])).resolves.toBe(9500);
    });

    it.each([
      { type: "payment_intent" as const, status: "refunded" as const },
      { type: "payment_intent" as const, status: "pending" as const },
      { type: "payment_intent" as const, status: "failed" as const },
      { type: "coupon_claim" as const, status: "succeeded" as const },
      { type: "manual_credit" as const, status: "succeeded" as const },
      { type: "affiliate_commission" as const, status: "succeeded" as const }
    ])("leaves out a $status $type", async ({ type, status }) => {
      const { stripeTransactionRepository, createTestTransaction } = setup();
      const counted = await createTestTransaction({ amount: 2000 });
      await createTestTransaction({ type, status, amount: 7000 });

      await expect(stripeTransactionRepository.sumNetCardPaymentsByOrganizations([counted.organizationId])).resolves.toBe(2000);
    });

    it("leaves out a payment lost to a dispute", async () => {
      const { stripeTransactionRepository, createTestTransaction } = setup();
      const counted = await createTestTransaction({ amount: 2000 });
      const disputed = await createTestTransaction({ amount: 7000 });
      await stripeTransactionRepository.updateById(disputed.id, { disputeClosedAt: new Date(), disputeLostAt: new Date() });

      await expect(stripeTransactionRepository.sumNetCardPaymentsByOrganizations([counted.organizationId])).resolves.toBe(2000);
    });

    it("leaves out the payments of organizations that are not given", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const counted = await createTestTransaction({ amount: 2000 });
      const other = await createTestUser();
      await createTestTransaction({ userId: other.id, amount: 7000 });

      await expect(stripeTransactionRepository.sumNetCardPaymentsByOrganizations([counted.organizationId])).resolves.toBe(2000);
    });

    it("returns 0 for no organizations and for organizations that paid nothing", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const payer = await createTestUser();

      await expect(stripeTransactionRepository.sumNetCardPaymentsByOrganizations([])).resolves.toBe(0);
      await expect(stripeTransactionRepository.sumNetCardPaymentsByOrganizations([await seedPersonalOrganizationIdOf(payer.id)])).resolves.toBe(0);
    });

    it("sums the payments of the personal organization while one of the payer's teams is active", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const payer = await createTestUser();
      const personalOrganizationId = await seedPersonalOrganizationIdOf(payer.id);
      const team = await seedOrganization({ type: "team", createdByUserId: payer.id });
      await createTestTransaction({ userId: payer.id, organizationId: personalOrganizationId, amount: 6000 });

      await expect(
        inOrganization({ user: payer, organizationId: team.id }, () =>
          stripeTransactionRepository.sumNetCardPaymentsByOrganizations([personalOrganizationId, team.id])
        )
      ).resolves.toBe(6000);
    });
  });

  describe("findUserIdsWithNetCardSpendAtLeast", () => {
    it("finds a person whose personal and team card payments, net of partial refunds, reach the minimum", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const payer = await createTestUser();
      const team = await seedOrganization({ type: "team", createdByUserId: payer.id });
      await createTestTransaction({ userId: payer.id, amount: 6000 });
      await createTestTransaction({ userId: payer.id, organizationId: team.id, amount: 5500, amountRefunded: 1500 });

      await expect(stripeTransactionRepository.findUserIdsWithNetCardSpendAtLeast(10_000)).resolves.toContain(payer.id);
      await expect(stripeTransactionRepository.findUserIdsWithNetCardSpendAtLeast(10_001)).resolves.not.toContain(payer.id);
    });

    it("credits a team's payments to whoever created the team, not to the member who paid", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const creator = await createTestUser();
      const member = await createTestUser();
      const team = await seedOrganization({ type: "team", createdByUserId: creator.id });
      await createTestTransaction({ userId: member.id, organizationId: team.id, amount: 10_000 });

      const userIds = await stripeTransactionRepository.findUserIdsWithNetCardSpendAtLeast(10_000);

      expect(userIds).toContain(creator.id);
      expect(userIds).not.toContain(member.id);
    });

    it.each([
      { type: "payment_intent" as const, status: "refunded" as const },
      { type: "payment_intent" as const, status: "pending" as const },
      { type: "coupon_claim" as const, status: "succeeded" as const },
      { type: "manual_credit" as const, status: "succeeded" as const }
    ])("leaves out a $status $type", async ({ type, status }) => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const payer = await createTestUser();
      await createTestTransaction({ userId: payer.id, amount: 5000 });
      await createTestTransaction({ userId: payer.id, type, status, amount: 5000 });

      await expect(stripeTransactionRepository.findUserIdsWithNetCardSpendAtLeast(10_000)).resolves.not.toContain(payer.id);
    });

    it("leaves out a payment lost to a dispute", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const payer = await createTestUser();
      await createTestTransaction({ userId: payer.id, amount: 5000 });
      const disputed = await createTestTransaction({ userId: payer.id, amount: 5000 });
      await stripeTransactionRepository.updateById(disputed.id, { disputeClosedAt: new Date(), disputeLostAt: new Date() });

      await expect(stripeTransactionRepository.findUserIdsWithNetCardSpendAtLeast(10_000)).resolves.not.toContain(payer.id);
    });

    it.each([{ revoked: false }, { revoked: true }])("leaves out an affiliate when revoked is $revoked", async ({ revoked }) => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const payer = await createTestUser();
      await createTestTransaction({ userId: payer.id, amount: 10_000 });
      await container.resolve(AffiliateRepository).create({
        userId: payer.id,
        code: faker.string.alpha({ length: 8, casing: "lower" }),
        approvedAt: new Date(),
        approvedBy: "ops@akash.network",
        ...(revoked && { revokedAt: new Date(), revokedBy: "ops@akash.network" })
      });

      await expect(stripeTransactionRepository.findUserIdsWithNetCardSpendAtLeast(10_000)).resolves.not.toContain(payer.id);
    });

    it("leaves out a person already invited", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const payer = await createTestUser();
      await createTestTransaction({ userId: payer.id, amount: 10_000 });
      await container.resolve(AffiliateInvitationRepository).claim(payer.id, new Date());

      await expect(stripeTransactionRepository.findUserIdsWithNetCardSpendAtLeast(10_000)).resolves.not.toContain(payer.id);
    });

    it("finds a person once whatever the number of payments", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const payer = await createTestUser();
      await createTestTransaction({ userId: payer.id, amount: 6000 });
      await createTestTransaction({ userId: payer.id, amount: 6000 });

      const userIds = await stripeTransactionRepository.findUserIdsWithNetCardSpendAtLeast(10_000);

      expect(userIds.filter(userId => userId === payer.id)).toEqual([payer.id]);
    });

    it("finds people while one of their teams is the active organization", async () => {
      const { stripeTransactionRepository, createTestUser, createTestTransaction } = setup();
      const payer = await createTestUser();
      const team = await seedOrganization({ type: "team", createdByUserId: payer.id });
      await createTestTransaction({ userId: payer.id, amount: 10_000 });

      await expect(
        inOrganization({ user: payer, organizationId: team.id }, () => stripeTransactionRepository.findUserIdsWithNetCardSpendAtLeast(10_000))
      ).resolves.toContain(payer.id);
    });
  });

  describe("hasCompletedPaidTransactionOfAtLeast", () => {
    it.each([
      { amount: 10000, expected: true },
      { amount: 10001, expected: true },
      { amount: 9999, expected: false }
    ])("answers $expected for a purchase of $amount cents against a 10000 cents minimum", async ({ amount, expected }) => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), amount });

      await expect(stripeTransactionRepository.hasCompletedPaidTransactionOfAtLeast({ userId: user.id }, 10000)).resolves.toBe(expected);
    });

    it.each([
      { status: "succeeded" as const, expected: true },
      { status: "refunded" as const, expected: true },
      { status: "created" as const, expected: false },
      { status: "failed" as const, expected: false }
    ])("answers $expected for a large payment_intent in $status", async ({ status, expected }) => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), amount: 10000, status });

      await expect(stripeTransactionRepository.hasCompletedPaidTransactionOfAtLeast({ userId: user.id }, 10000)).resolves.toBe(expected);
    });

    it("never counts a coupon claim", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), type: "coupon_claim", amount: 10000 });

      await expect(stripeTransactionRepository.hasCompletedPaidTransactionOfAtLeast({ userId: user.id }, 10000)).resolves.toBe(false);
    });

    it("keeps a member's large purchase for a team apart from the member's own account", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const { organization: team } = await seedOrganizationWithOwner();
      const user = await createTestUser();
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), organizationId: team.id, amount: 10000 });

      await expect(stripeTransactionRepository.hasCompletedPaidTransactionOfAtLeast({ organizationId: team.id }, 10000)).resolves.toBe(true);
      await expect(stripeTransactionRepository.hasCompletedPaidTransactionOfAtLeast({ userId: user.id }, 10000)).resolves.toBe(false);
    });
  });

  describe("hasReceivedFirstPurchaseBonus", () => {
    it.each(["succeeded" as const, "refunded" as const])("counts a bonus the person received on a purchase now %s", async status => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), status, bonusAmount: 1000 });

      await expect(stripeTransactionRepository.hasReceivedFirstPurchaseBonus(user.id)).resolves.toBe(true);
    });

    it("ignores purchases that carried no bonus and bonuses of other people", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const [user, otherUser] = await Promise.all([createTestUser(), createTestUser()]);
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), bonusAmount: 0 });
      await stripeTransactionRepository.create({ ...(await transactionInput(otherUser.id)), bonusAmount: 1000 });

      await expect(stripeTransactionRepository.hasReceivedFirstPurchaseBonus(user.id)).resolves.toBe(false);
    });

    it("sees a bonus the person received for a team while another organization is active", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const [{ organization: team }, { organization: otherTeam }] = await Promise.all([seedOrganizationWithOwner(), seedOrganizationWithOwner()]);
      const user = await createTestUser();
      await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), organizationId: team.id, bonusAmount: 1000 });

      const hasBonus = await inOrganization({ user, organizationId: otherTeam.id }, () => stripeTransactionRepository.hasReceivedFirstPurchaseBonus(user.id));

      expect(hasBonus).toBe(true);
    });

    it("counts a bonus credited on chain for a purchase whose settlement has not committed", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      const purchase = await stripeTransactionRepository.create({ ...(await transactionInput(user.id)), status: "pending", amount: 10000 });
      await container
        .resolve(PaymentCreditRepository)
        .createPending({ transactionId: purchase.id, address: createAkashAddress(), amount: 11000, bonusAmount: 1000 });

      await expect(stripeTransactionRepository.hasReceivedFirstPurchaseBonus(user.id)).resolves.toBe(true);
    });

    it("leaves out the bonus credited for the purchase being settled and credits that carried none", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const user = await createTestUser();
      const [settling, unrewarded] = await Promise.all([
        stripeTransactionRepository.create({ ...(await transactionInput(user.id)), status: "pending" }),
        stripeTransactionRepository.create({ ...(await transactionInput(user.id)), status: "pending" })
      ]);
      const paymentCreditRepository = container.resolve(PaymentCreditRepository);
      await paymentCreditRepository.createPending({ transactionId: settling.id, address: createAkashAddress(), amount: 11000, bonusAmount: 1000 });
      await paymentCreditRepository.createPending({ transactionId: unrewarded.id, address: createAkashAddress(), amount: 5000, bonusAmount: 0 });

      await expect(stripeTransactionRepository.hasReceivedFirstPurchaseBonus(user.id, { excludeTransactionId: settling.id })).resolves.toBe(false);
    });
  });

  describe("recordFirstPurchaseBonus", () => {
    it("records the bonus of a person who holds none, whoever else holds one", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const [person, otherPerson] = await Promise.all([createTestUser(), createTestUser()]);
      await stripeTransactionRepository.create({ ...(await transactionInput(otherPerson.id)), bonusAmount: 1000 });
      const purchase = await stripeTransactionRepository.create({ ...(await transactionInput(person.id)) });

      const isRecorded = await stripeTransactionRepository.recordFirstPurchaseBonus(purchase.id, 1000);

      expect(isRecorded).toBe(true);
      expect(await stripeTransactionRepository.findById(purchase.id)).toMatchObject({ bonusAmount: 1000 });
    });

    it("refuses a second bonus to a person whose refunded one was for another team, leaving the settling transaction usable", async () => {
      const { stripeTransactionRepository, txService, createTestUser } = setup();
      const [{ organization: team }, { organization: otherTeam }] = await Promise.all([seedOrganizationWithOwner(), seedOrganizationWithOwner()]);
      const person = await createTestUser();
      await stripeTransactionRepository.create({ ...(await transactionInput(person.id)), organizationId: team.id, status: "refunded", bonusAmount: 1000 });
      const purchase = await stripeTransactionRepository.create({ ...(await transactionInput(person.id)), organizationId: otherTeam.id, status: "pending" });

      const isRecorded = await txService.transaction(async () => {
        const recorded = await stripeTransactionRepository.recordFirstPurchaseBonus(purchase.id, 1000);
        await stripeTransactionRepository.updateById(purchase.id, { status: "succeeded" });
        return recorded;
      });

      expect(isRecorded).toBe(false);
      expect(await stripeTransactionRepository.findById(purchase.id)).toMatchObject({ status: "succeeded", bonusAmount: 0 });
    });

    it("lets the bonuses of members who deleted their account sit side by side", async () => {
      const { stripeTransactionRepository } = setup();
      const { organization: team, user: member } = await seedOrganizationWithOwner();
      const detachedRecord = { ...(await transactionInput(member.id)), userId: null, organizationId: team.id };
      await stripeTransactionRepository.create({ ...detachedRecord, bonusAmount: 1000 });
      const purchase = await stripeTransactionRepository.create(detachedRecord);

      await expect(stripeTransactionRepository.recordFirstPurchaseBonus(purchase.id, 1000)).resolves.toBe(true);
    });

    it("rethrows a failure other than the person already holding a bonus", async () => {
      const { stripeTransactionRepository, createTestUser } = setup();
      const purchase = await stripeTransactionRepository.create(await transactionInput((await createTestUser()).id));

      await expect(stripeTransactionRepository.recordFirstPurchaseBonus(purchase.id, 2 ** 31)).rejects.toThrow();
    });
  });

  async function inOrganization<R>(context: Partial<OrganizationContext> & { user: UserOutput }, run: () => Promise<R>): Promise<R> {
    const executionContextService = container.resolve(ExecutionContextService);
    const { user, ...organizationContext } = context;

    return await executionContextService.runWithContext(async () => {
      executionContextService.set("CURRENT_USER", user);
      executionContextService.set("ORGANIZATION_CONTEXT", createOrganizationContext(organizationContext));
      return await run();
    });
  }

  describe("hasPaidUserWithEmailDomain", () => {
    it.each([
      { status: "succeeded" as const, expected: true },
      { status: "refunded" as const, expected: true },
      { status: "created" as const, expected: false },
      { status: "failed" as const, expected: false }
    ])("answers $expected for a payment_intent in $status", async ({ status, expected }) => {
      const { stripeTransactionRepository, createUserOnDomain } = setup();
      const domain = uniqueDomain();
      const user = await createUserOnDomain(domain);
      await stripeTransactionRepository.create({
        userId: user.id,
        organizationId: await seedPersonalOrganizationIdOf(user.id),
        type: "payment_intent",
        status,
        amount: 1000,
        currency: "usd"
      });

      await expect(stripeTransactionRepository.hasPaidUserWithEmailDomain(domain)).resolves.toBe(expected);
    });

    it.each([["manual_credit" as const], ["coupon_claim" as const]])("does not count a %s, so a granted credit cannot shield a domain", async type => {
      const { stripeTransactionRepository, createUserOnDomain } = setup();
      const domain = uniqueDomain();
      const user = await createUserOnDomain(domain);
      await stripeTransactionRepository.create({
        userId: user.id,
        organizationId: await seedPersonalOrganizationIdOf(user.id),
        type,
        status: "succeeded",
        amount: 1000,
        currency: "usd"
      });

      await expect(stripeTransactionRepository.hasPaidUserWithEmailDomain(domain)).resolves.toBe(false);
    });

    it("matches the domain part only, never a domain that merely contains it", async () => {
      const { stripeTransactionRepository, createUserOnDomain } = setup();
      const domain = uniqueDomain();
      const lookalikes = [`x${domain}`, `${domain}.attacker.net`];
      for (const lookalike of lookalikes) {
        const user = await createUserOnDomain(lookalike);
        await stripeTransactionRepository.create({
          userId: user.id,
          organizationId: await seedPersonalOrganizationIdOf(user.id),
          type: "payment_intent",
          status: "succeeded",
          amount: 1000,
          currency: "usd"
        });
      }

      await expect(stripeTransactionRepository.hasPaidUserWithEmailDomain(domain)).resolves.toBe(false);
    });

    it("counts a payment from an account on a subdomain of the domain", async () => {
      const { stripeTransactionRepository, createUserOnDomain } = setup();
      const domain = uniqueDomain();
      const user = await createUserOnDomain(`eu.mail.${domain}`);
      await stripeTransactionRepository.create({
        userId: user.id,
        organizationId: await seedPersonalOrganizationIdOf(user.id),
        type: "payment_intent",
        status: "succeeded",
        amount: 1000,
        currency: "usd"
      });

      await expect(stripeTransactionRepository.hasPaidUserWithEmailDomain(domain)).resolves.toBe(true);
    });

    it("matches a stored address whatever its case", async () => {
      const { stripeTransactionRepository, createUserOnDomain } = setup();
      const domain = uniqueDomain();
      const user = await createUserOnDomain(domain.toUpperCase());
      await stripeTransactionRepository.create({
        userId: user.id,
        organizationId: await seedPersonalOrganizationIdOf(user.id),
        type: "payment_intent",
        status: "succeeded",
        amount: 1000,
        currency: "usd"
      });

      await expect(stripeTransactionRepository.hasPaidUserWithEmailDomain(domain)).resolves.toBe(true);
    });

    it("answers false for a domain nobody has paid from", async () => {
      const { stripeTransactionRepository, createUserOnDomain } = setup();
      const domain = uniqueDomain();
      await createUserOnDomain(domain);

      await expect(stripeTransactionRepository.hasPaidUserWithEmailDomain(domain)).resolves.toBe(false);
    });
  });

  function uniqueDomain() {
    return `${faker.string.alphanumeric(16).toLowerCase()}.com`;
  }

  function setup() {
    const stripeTransactionRepository = container.resolve(StripeTransactionRepository);
    const userRepository = container.resolve(UserRepository);
    const txService = container.resolve(TxService);
    const createdUserIds: string[] = [];
    let testUserId: string | undefined;

    cleanup = async () => {
      if (createdUserIds.length > 0) {
        await userRepository.deleteById(createdUserIds);
      }
    };

    // Deleting the user cascades to its stripe transactions, so tracking users is enough for cleanup.
    async function getTestUserId() {
      if (!testUserId) {
        const user = await userRepository.create({});
        createdUserIds.push(user.id);
        testUserId = user.id;
      }
      return testUserId;
    }

    async function createUserOnDomain(domain: string) {
      const user = await userRepository.create({ userId: faker.string.uuid(), email: `${faker.string.alphanumeric(10)}@${domain}` });
      createdUserIds.push(user.id);
      return user;
    }

    async function createTestTransaction(overrides: Partial<StripeTransactionInput> = {}) {
      const userId = overrides.userId ?? (await getTestUserId());

      return stripeTransactionRepository.create({
        userId,
        organizationId: await seedPersonalOrganizationIdOf(userId),
        type: "payment_intent",
        status: "succeeded",
        amount: faker.number.int({ min: 1000, max: 100000 }),
        currency: "usd",
        ...overrides
      });
    }

    async function createTestUser() {
      const user = await userRepository.create({});
      createdUserIds.push(user.id);
      return user;
    }

    async function createTestCommission(userId: string, overrides: Partial<StripeTransactionInput> = {}) {
      return stripeTransactionRepository.create({
        userId,
        organizationId: await seedPersonalOrganizationIdOf(userId),
        type: "affiliate_commission",
        status: "succeeded",
        amount: faker.number.int({ min: 100, max: 1000 }),
        amountRefunded: 0,
        currency: "usd",
        ...overrides
      });
    }

    async function createCommissionTakenBackInFull(sourceTransactionId: string) {
      const affiliate = await createTestUser();
      const commission = await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId: await seedPersonalOrganizationIdOf(affiliate.id),
        amount: 500,
        sourceTransactionId
      });
      await stripeTransactionRepository.updateById(commission.id, { status: "refunded", amountRefunded: 500 });
      return commission;
    }

    async function createCommissionAndBonus(sourceTransactionId: string) {
      const affiliate = await createTestUser();
      const organizationId = await seedPersonalOrganizationIdOf(affiliate.id);
      const commission = await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId,
        amount: 150,
        sourceTransactionId
      });
      const bonus = await stripeTransactionRepository.createAffiliateCommission({
        userId: affiliate.id,
        organizationId,
        amount: 500,
        sourceTransactionId,
        affiliateBonus: true
      });
      return { commission, bonus };
    }

    return {
      stripeTransactionRepository,
      userRepository,
      txService,
      createTestTransaction,
      createTestCommission,
      createCommissionTakenBackInFull,
      createCommissionAndBonus,
      createTestUser,
      createUserOnDomain
    };
  }
});
