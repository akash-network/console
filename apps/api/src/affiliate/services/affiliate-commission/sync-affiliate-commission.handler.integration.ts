import { faker } from "@faker-js/faker";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { addDays, subDays } from "date-fns";
import { container } from "tsyringe";

import { AffiliateRepository } from "@src/affiliate/repositories/affiliate/affiliate.repository";
import { ReferralRepository } from "@src/affiliate/repositories/referral/referral.repository";
import { PaymentMethodRepository, StripeTransactionRepository, UserWalletRepository } from "@src/billing/repositories";
import { RefillService } from "@src/billing/services/refill/refill.service";
import { JOB_NAME } from "@src/core";
import { SyncAffiliateCommissionHandler } from "./sync-affiliate-commission.handler";
import { type AffiliateCommissionSyncTrigger, SyncAffiliateCommission } from "./sync-affiliate-commission.job";

import { seedOrganization, seedOrganizationMember } from "@test/seeders/db/organization.seeder";
import { seedPaymentCredit } from "@test/seeders/db/payment-credit.seeder";
import { seedPersonalOrganizationIdOf, seedUser, seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { deleteCompletedJobs, expectJobCompleted, findJobRows, makeJobDue, useJobWorkers } from "@test/services/job-queue-harness";
import { holdTransaction, waitForLockWait } from "@test/services/lock-wait";

const jobWorkers = useJobWorkers(() => [container.resolve(SyncAffiliateCommissionHandler)]);

describe(SyncAffiliateCommissionHandler.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("holds the affiliate's commission on a referred user's payment and schedules its release, run the way a worker runs it", async () => {
    const { payment, affiliateUser, topUpWallet, syncCommissionOf } = await setup({ paymentAmount: 1234 });

    await syncCommissionOf(payment.id);

    const commission = await container.resolve(StripeTransactionRepository).findAffiliateCommissionBySource(payment.id, { bonus: false });
    expect(commission).toMatchObject({
      userId: affiliateUser.id,
      type: "affiliate_commission",
      status: "pending",
      amount: 61,
      sourceTransactionId: payment.id
    });
    const [releaseJob] = await findJobRows(SyncAffiliateCommission[JOB_NAME], { data: { transactionId: payment.id, trigger: "release" } });
    expect(new Date(releaseJob.start_after).getTime()).toBeGreaterThan(Date.now() + 29 * 24 * 60 * 60 * 1000);
    expect(topUpWallet).not.toHaveBeenCalled();
  });

  it("credits the held commission once the hold ends", async () => {
    const { affiliateWallet, payment, affiliateUser, topUpWallet, syncCommissionOf, releaseCommissionOf } = await setup({ paymentAmount: 1234 });
    await syncCommissionOf(payment.id);

    await releaseCommissionOf(payment.id);

    const commission = await container.resolve(StripeTransactionRepository).findAffiliateCommissionBySource(payment.id, { bonus: false });
    expect(commission).toMatchObject({ status: "succeeded", amount: 61, amountRefunded: 0 });
    expect(topUpWallet).toHaveBeenCalledExactlyOnceWith(
      61,
      { userId: affiliateUser.id, organizationId: affiliateWallet.organizationId },
      {
        endTrial: false,
        liftAbuseLock: false,
        payment: { source: "affiliate_commission", transactionId: commission?.id, currency: "usd" }
      }
    );
  });

  it("files the commission under the affiliate's personal organization", async () => {
    const { payment, affiliateUser, affiliateWallet, topUpWallet, syncCommissionOf, releaseCommissionOf } = await setup();
    const personalOrganizationId = affiliateWallet.organizationId;

    await syncCommissionOf(payment.id);
    await releaseCommissionOf(payment.id);

    const commission = await container.resolve(StripeTransactionRepository).findAffiliateCommissionBySource(payment.id, { bonus: false });
    expect(commission).toMatchObject({ userId: affiliateUser.id, organizationId: personalOrganizationId });
    expect(topUpWallet).toHaveBeenCalledWith(500, { userId: affiliateUser.id, organizationId: personalOrganizationId }, expect.anything());
  });

  it("credits a payment another member made for a team the referred user created", async () => {
    const { payer, affiliateUser, topUpWallet, syncCommissionOf, releaseCommissionOf } = await setup();
    const team = await seedOrganization({ type: "team", createdByUserId: payer.id });
    const teammate = await seedUser();
    const payment = await createPayment({ userId: teammate.id, organizationId: team.id });

    await syncCommissionOf(payment.id);
    await releaseCommissionOf(payment.id);

    await expect(container.resolve(StripeTransactionRepository).findAffiliateCommissionBySource(payment.id, { bonus: false })).resolves.toMatchObject({
      userId: affiliateUser.id,
      amount: 500
    });
    expect(topUpWallet).toHaveBeenCalledWith(500, expect.objectContaining({ userId: affiliateUser.id }), expect.anything());
  });

  it("records nothing for a payment by a team the referred user only joined", async () => {
    const { payer, topUpWallet, syncCommissionOf } = await setup();
    const team = await seedOrganization({ type: "team", createdByUserId: (await seedUser()).id });
    await seedOrganizationMember({ organizationId: team.id, userId: payer.id });
    const payment = await createPayment({ userId: payer.id, organizationId: team.id });

    await syncCommissionOf(payment.id);

    await expect(container.resolve(StripeTransactionRepository).findAffiliateCommissionBySource(payment.id, { bonus: false })).resolves.toBeUndefined();
    expect(topUpWallet).not.toHaveBeenCalled();
  });

  it("records nothing when the payer's card is saved in a team the affiliate belongs to", async () => {
    const { payment, payer, affiliateUser, topUpWallet, syncCommissionOf } = await setup();
    const affiliateTeam = await seedOrganization({ type: "team" });
    await seedOrganizationMember({ organizationId: affiliateTeam.id, userId: affiliateUser.id });
    const fingerprint = faker.string.alphanumeric(16);
    const paymentMethodRepository = container.resolve(PaymentMethodRepository);
    await paymentMethodRepository.create({
      userId: payer.id,
      organizationId: await seedPersonalOrganizationIdOf(payer.id),
      fingerprint,
      paymentMethodId: `pm_${faker.string.alphanumeric(24)}`
    });
    await paymentMethodRepository.create({
      userId: (await seedUser()).id,
      organizationId: affiliateTeam.id,
      fingerprint,
      paymentMethodId: `pm_${faker.string.alphanumeric(24)}`
    });

    await syncCommissionOf(payment.id);

    await expect(container.resolve(StripeTransactionRepository).findAffiliateCommissionBySource(payment.id, { bonus: false })).resolves.toBeUndefined();
    expect(topUpWallet).not.toHaveBeenCalled();
  });

  it("records nothing when the payer saved the same card as the affiliate", async () => {
    const { affiliateWallet, payment, payer, affiliateUser, topUpWallet, syncCommissionOf } = await setup();
    const paymentMethodRepository = container.resolve(PaymentMethodRepository);
    const fingerprint = faker.string.alphanumeric(16);
    await paymentMethodRepository.create({
      userId: payer.id,
      organizationId: await seedPersonalOrganizationIdOf(payer.id),
      fingerprint,
      paymentMethodId: `pm_${faker.string.alphanumeric(24)}`
    });
    await paymentMethodRepository.create({
      userId: affiliateUser.id,
      organizationId: affiliateWallet.organizationId,
      fingerprint,
      paymentMethodId: `pm_${faker.string.alphanumeric(24)}`
    });

    await syncCommissionOf(payment.id);

    await expect(container.resolve(StripeTransactionRepository).findAffiliateCommissionBySource(payment.id, { bonus: false })).resolves.toBeUndefined();
    expect(topUpWallet).not.toHaveBeenCalled();
  });

  it("records nothing for an affiliate whose wallet is locked for abuse", async () => {
    const { payment, affiliateWallet, topUpWallet, syncCommissionOf } = await setup();
    await container.resolve(UserWalletRepository).lockForAbuse(affiliateWallet.id, "trial_abuse");

    await syncCommissionOf(payment.id);

    await expect(container.resolve(StripeTransactionRepository).findAffiliateCommissionBySource(payment.id, { bonus: false })).resolves.toBeUndefined();
    expect(topUpWallet).not.toHaveBeenCalled();
  });

  it("records nothing until the referred user's payment has been credited", async () => {
    const { payer, topUpWallet, syncCommissionOf } = await setup();
    const payment = await createPayment({ userId: payer.id, creditStatus: "pending" });

    await syncCommissionOf(payment.id);

    await expect(container.resolve(StripeTransactionRepository).findAffiliateCommissionBySource(payment.id, { bonus: false })).resolves.toBeUndefined();
    await expect(findJobRows(SyncAffiliateCommission[JOB_NAME], { data: { transactionId: payment.id, trigger: "release" } })).resolves.toEqual([]);
    expect(topUpWallet).not.toHaveBeenCalled();
  });

  it("cancels the held commission when the affiliate is revoked before the hold ends", async () => {
    const { payment, affiliate, topUpWallet, syncCommissionOf, releaseCommissionOf } = await setup();
    await syncCommissionOf(payment.id);
    await container.resolve(AffiliateRepository).revokeIfActive(affiliate.id, { revokedAt: new Date(), revokedBy: "ops@akash.network" });

    await releaseCommissionOf(payment.id);

    await expect(container.resolve(StripeTransactionRepository).findAffiliateCommissionBySource(payment.id, { bonus: false })).resolves.toMatchObject({
      status: "canceled",
      amount: 500,
      amountRefunded: 500
    });
    expect(topUpWallet).not.toHaveBeenCalled();
  });

  it("cancels the held commission when the affiliate's wallet is locked for abuse while its release runs", async () => {
    const { payment, affiliateWallet, topUpWallet, syncCommissionOf, releaseCommissionOf } = await setup();
    await syncCommissionOf(payment.id);
    const abuseLock = holdTransaction(() => container.resolve(UserWalletRepository).lockForAbuse(affiliateWallet.id, "trial_abuse"));
    await abuseLock.held;

    const release = releaseCommissionOf(payment.id);
    await waitForLockWait('select %from "user_wallets"%for update');
    abuseLock.release();
    await abuseLock.committed;
    await release;

    await expect(container.resolve(StripeTransactionRepository).findAffiliateCommissionBySource(payment.id, { bonus: false })).resolves.toMatchObject({
      status: "canceled",
      amount: 500,
      amountRefunded: 500
    });
    expect(topUpWallet).not.toHaveBeenCalled();
  });

  it("shrinks the held commission without touching the affiliate's balance when the payment is partly refunded during the hold", async () => {
    const { payment, reduceWalletBalance, syncCommissionOf, releaseCommissionOf, topUpWallet } = await setup();
    await syncCommissionOf(payment.id);
    await container.resolve(StripeTransactionRepository).updateById(payment.id, { amountRefunded: 4000 });

    await syncCommissionOf(payment.id, "refund");

    await expect(container.resolve(StripeTransactionRepository).findAffiliateCommissionBySource(payment.id, { bonus: false })).resolves.toMatchObject({
      status: "pending",
      amountRefunded: 200
    });
    expect(reduceWalletBalance).not.toHaveBeenCalled();

    await releaseCommissionOf(payment.id);

    expect(topUpWallet).toHaveBeenCalledExactlyOnceWith(300, expect.anything(), expect.anything());
  });

  it("keeps the commission held when the hold ends during a dispute, then credits it once the dispute closes in Console's favour", async () => {
    const { payment, topUpWallet, syncCommissionOf, releaseCommissionOf } = await setup();
    const stripeTransactionRepository = container.resolve(StripeTransactionRepository);
    await syncCommissionOf(payment.id);
    const held = await stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false });
    await stripeTransactionRepository.updateById(held!.id, { createdAt: subDays(new Date(), 31) });
    await stripeTransactionRepository.updateById(payment.id, { disputeOpenedAt: subDays(new Date(), 2) });

    await releaseCommissionOf(payment.id);

    await expect(stripeTransactionRepository.findById(held!.id)).resolves.toMatchObject({ status: "pending", amountRefunded: 0 });
    expect(topUpWallet).not.toHaveBeenCalled();

    await stripeTransactionRepository.updateById(payment.id, { disputeClosedAt: subDays(new Date(), 1) });
    await syncCommissionOf(payment.id, "dispute");

    await expect(stripeTransactionRepository.findById(held!.id)).resolves.toMatchObject({ status: "succeeded", amount: 500, amountRefunded: 0 });
    expect(topUpWallet).toHaveBeenCalledExactlyOnceWith(500, expect.anything(), expect.anything());
  });

  it("cancels the commission held through a dispute once the dispute is lost", async () => {
    const { payment, topUpWallet, reduceWalletBalance, syncCommissionOf, releaseCommissionOf } = await setup();
    const stripeTransactionRepository = container.resolve(StripeTransactionRepository);
    await syncCommissionOf(payment.id);
    const held = await stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false });
    await stripeTransactionRepository.updateById(held!.id, { createdAt: subDays(new Date(), 31) });
    await stripeTransactionRepository.updateById(payment.id, { disputeOpenedAt: subDays(new Date(), 2) });
    await releaseCommissionOf(payment.id);
    const lostAt = subDays(new Date(), 1);
    await stripeTransactionRepository.updateById(payment.id, { disputeClosedAt: lostAt, disputeLostAt: lostAt });

    await syncCommissionOf(payment.id, "dispute");

    await expect(stripeTransactionRepository.findById(held!.id)).resolves.toMatchObject({ status: "canceled", amount: 500, amountRefunded: 500 });
    expect(topUpWallet).not.toHaveBeenCalled();
    expect(reduceWalletBalance).not.toHaveBeenCalled();
  });

  it("takes the credited commission back while the disputed funds are withdrawn, then credits it again once the dispute closes in Console's favour", async () => {
    const { affiliateWallet, payment, affiliateUser, topUpWallet, reduceWalletBalance, syncCommissionOf, creditCommissionOf } = await setup();
    const stripeTransactionRepository = container.resolve(StripeTransactionRepository);
    const credited = await creditCommissionOf(payment.id);
    await stripeTransactionRepository.updateById(payment.id, { disputeOpenedAt: subDays(new Date(), 3), disputeFundsWithdrawnAt: subDays(new Date(), 2) });

    await syncCommissionOf(payment.id, "dispute");

    await expect(stripeTransactionRepository.findById(credited.id)).resolves.toMatchObject({ status: "refunded", amount: 500, amountRefunded: 500 });
    expect(reduceWalletBalance).toHaveBeenCalledExactlyOnceWith(
      500,
      { userId: affiliateUser.id, organizationId: affiliateWallet.organizationId },
      { currency: "usd", transactionId: credited.id, refundedBefore: 0, refundedAfter: 500 }
    );
    const held = await stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false });
    expect(held).toMatchObject({ userId: affiliateUser.id, status: "pending", amount: 500, amountRefunded: 0, createdAt: credited.createdAt });
    expect(held?.id).not.toBe(credited.id);

    await stripeTransactionRepository.updateById(payment.id, { disputeClosedAt: subDays(new Date(), 1) });
    await deleteCompletedJobs(SyncAffiliateCommission[JOB_NAME]);
    await syncCommissionOf(payment.id, "dispute");

    await expect(stripeTransactionRepository.findById(held!.id)).resolves.toMatchObject({ status: "succeeded", amount: 500, amountRefunded: 0 });
    await expect(stripeTransactionRepository.findById(credited.id)).resolves.toMatchObject({ status: "refunded", amountRefunded: 500 });
    expect(topUpWallet).toHaveBeenCalledTimes(2);
    expect(topUpWallet).toHaveBeenLastCalledWith(
      500,
      { userId: affiliateUser.id, organizationId: affiliateWallet.organizationId },
      expect.objectContaining({ payment: { source: "affiliate_commission", transactionId: held!.id, currency: "usd" } })
    );
    expect(reduceWalletBalance).toHaveBeenCalledOnce();
  });

  it("takes the credited commission back once, however often the withdrawal is synced, and for good once the dispute is lost", async () => {
    const { payment, topUpWallet, reduceWalletBalance, syncCommissionOf, creditCommissionOf } = await setup();
    const stripeTransactionRepository = container.resolve(StripeTransactionRepository);
    const credited = await creditCommissionOf(payment.id);
    await stripeTransactionRepository.updateById(payment.id, { disputeFundsWithdrawnAt: subDays(new Date(), 2) });
    await syncCommissionOf(payment.id, "dispute");
    const held = await stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false });

    await deleteCompletedJobs(SyncAffiliateCommission[JOB_NAME]);
    await syncCommissionOf(payment.id, "dispute");

    await expect(stripeTransactionRepository.findById(held!.id)).resolves.toMatchObject({ status: "pending", amount: 500, amountRefunded: 0 });
    expect(reduceWalletBalance).toHaveBeenCalledOnce();

    const lostAt = subDays(new Date(), 1);
    await stripeTransactionRepository.updateById(payment.id, { disputeClosedAt: lostAt, disputeLostAt: lostAt });
    await deleteCompletedJobs(SyncAffiliateCommission[JOB_NAME]);
    await syncCommissionOf(payment.id, "dispute");

    await expect(stripeTransactionRepository.findById(held!.id)).resolves.toMatchObject({ status: "canceled", amount: 500, amountRefunded: 500 });
    await expect(stripeTransactionRepository.findById(credited.id)).resolves.toMatchObject({ status: "refunded", amount: 500, amountRefunded: 500 });
    expect(reduceWalletBalance).toHaveBeenCalledOnce();
    expect(topUpWallet).toHaveBeenCalledOnce();
  });

  it("takes back a refund from a held commission whose release credit landed before its sync rolled back", async () => {
    const { affiliateWallet, payment, affiliateUser, reduceWalletBalance, topUpWallet, syncCommissionOf, releaseCommissionOf } = await setup();
    const stripeTransactionRepository = container.resolve(StripeTransactionRepository);
    await syncCommissionOf(payment.id);
    const held = await stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false });
    await seedPaymentCredit({ transactionId: held!.id, status: "landed", amount: 500, bonusAmount: 0 });
    await stripeTransactionRepository.updateById(payment.id, { amountRefunded: 10000 });

    await syncCommissionOf(payment.id, "refund");

    await expect(stripeTransactionRepository.findById(held!.id)).resolves.toMatchObject({ status: "refunded", amount: 500, amountRefunded: 500 });
    expect(reduceWalletBalance).toHaveBeenCalledWith(
      500,
      { userId: affiliateUser.id, organizationId: affiliateWallet.organizationId },
      { currency: "usd", transactionId: held!.id, refundedBefore: 0, refundedAfter: 500 }
    );

    await releaseCommissionOf(payment.id);

    expect(topUpWallet).not.toHaveBeenCalled();
  });

  it("takes back the whole credit when the release retries on a commission a full refund canceled before its credit was seen", async () => {
    const { affiliateWallet, payment, affiliateUser, reduceWalletBalance, topUpWallet, syncCommissionOf, releaseCommissionOf } = await setup();
    const stripeTransactionRepository = container.resolve(StripeTransactionRepository);
    await syncCommissionOf(payment.id);
    const { id } = (await stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false }))!;
    await stripeTransactionRepository.updateById(id, { status: "canceled", amountRefunded: 500 });
    await seedPaymentCredit({ transactionId: id, status: "landed", amount: 500, bonusAmount: 0 });
    await stripeTransactionRepository.updateById(payment.id, { amountRefunded: 10000 });

    await releaseCommissionOf(payment.id);

    await expect(stripeTransactionRepository.findById(id)).resolves.toMatchObject({ status: "refunded", amount: 500, amountRefunded: 500 });
    expect(reduceWalletBalance).toHaveBeenCalledWith(
      500,
      { userId: affiliateUser.id, organizationId: affiliateWallet.organizationId },
      { currency: "usd", transactionId: id, refundedBefore: 0, refundedAfter: 500 }
    );
    expect(topUpWallet).not.toHaveBeenCalled();
  });

  it("takes back the commission on the refunded part of a referred user's payment after its release, run the way a worker runs it", async () => {
    const { affiliateWallet, payment, affiliateUser, reduceWalletBalance, syncCommissionOf } = await setup({
      paymentAmount: 10000,
      paymentAmountRefunded: 4000
    });
    const stripeTransactionRepository = container.resolve(StripeTransactionRepository);
    const { id } = await stripeTransactionRepository.createAffiliateCommission({
      userId: affiliateUser.id,
      organizationId: affiliateWallet.organizationId!,
      amount: 500,
      sourceTransactionId: payment.id
    });
    const commission = await stripeTransactionRepository.updateById(id, { status: "succeeded" }, { returning: true });

    await syncCommissionOf(payment.id, "refund");

    await expect(stripeTransactionRepository.findById(commission.id)).resolves.toMatchObject({ status: "succeeded", amount: 500, amountRefunded: 200 });
    expect(reduceWalletBalance).toHaveBeenCalledWith(
      200,
      { userId: affiliateUser.id, organizationId: affiliateWallet.organizationId },
      { currency: "usd", transactionId: commission.id, refundedBefore: 0, refundedAfter: 200 }
    );
  });

  it("records nothing when a refund sync finds no commission to take back", async () => {
    const { payment, topUpWallet, reduceWalletBalance, syncCommissionOf } = await setup({ paymentAmountRefunded: 4000 });

    await syncCommissionOf(payment.id, "refund");

    await expect(container.resolve(StripeTransactionRepository).findAffiliateCommissionBySource(payment.id, { bonus: false })).resolves.toBeUndefined();
    expect(topUpWallet).not.toHaveBeenCalled();
    expect(reduceWalletBalance).not.toHaveBeenCalled();
  });

  it("credits only what is left of the commission when the payment was partly refunded before the settlement sync ran", async () => {
    const { affiliateWallet, payment, affiliateUser, topUpWallet, reduceWalletBalance, syncCommissionOf, releaseCommissionOf } = await setup({
      paymentAmount: 10000,
      paymentAmountRefunded: 4000
    });

    await syncCommissionOf(payment.id);
    await releaseCommissionOf(payment.id);

    await expect(container.resolve(StripeTransactionRepository).findAffiliateCommissionBySource(payment.id, { bonus: false })).resolves.toMatchObject({
      userId: affiliateUser.id,
      status: "succeeded",
      amount: 500,
      amountRefunded: 200
    });
    expect(topUpWallet).toHaveBeenCalledExactlyOnceWith(300, { userId: affiliateUser.id, organizationId: affiliateWallet.organizationId }, expect.anything());
    expect(reduceWalletBalance).not.toHaveBeenCalled();
  });

  it("records nothing for a payment that has not settled", async () => {
    const { payment, topUpWallet, syncCommissionOf } = await setup({ paymentStatus: "pending" });

    await syncCommissionOf(payment.id);

    await expect(container.resolve(StripeTransactionRepository).findAffiliateCommissionBySource(payment.id, { bonus: false })).resolves.toBeUndefined();
    expect(topUpWallet).not.toHaveBeenCalled();
  });

  it("cancels both the commission and the bonus when the first payment is fully refunded during the hold, and holds no bonus on a later payment", async () => {
    const { payment, payer, topUpWallet, reduceWalletBalance, syncCommissionOf } = await setup();
    const stripeTransactionRepository = container.resolve(StripeTransactionRepository);
    await syncCommissionOf(payment.id);
    await stripeTransactionRepository.updateById(payment.id, { amountRefunded: 10000 });

    await syncCommissionOf(payment.id, "refund");

    await expect(stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false })).resolves.toMatchObject({
      status: "canceled",
      amount: 500,
      amountRefunded: 500
    });
    await expect(stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: true })).resolves.toMatchObject({
      status: "canceled",
      amount: 500,
      amountRefunded: 500
    });

    const laterPayment = await createPayment({ userId: payer.id });
    await syncCommissionOf(laterPayment.id);

    await expect(stripeTransactionRepository.findAffiliateCommissionBySource(laterPayment.id, { bonus: false })).resolves.toMatchObject({ status: "pending" });
    await expect(stripeTransactionRepository.findAffiliateCommissionBySource(laterPayment.id, { bonus: true })).resolves.toBeUndefined();
    expect(topUpWallet).not.toHaveBeenCalled();
    expect(reduceWalletBalance).not.toHaveBeenCalled();
  });

  it("credits the commission but keeps the bonus held and rechecks it the next day while the referred user has not deployed", async () => {
    const { payment, topUpWallet, syncCommissionOf, releaseCommissionOf } = await setup();
    const stripeTransactionRepository = container.resolve(StripeTransactionRepository);
    await syncCommissionOf(payment.id);
    const releaseStartedAt = new Date();

    await releaseCommissionOf(payment.id);

    const releaseEndedAt = new Date();
    const commission = await stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: false });
    expect(commission).toMatchObject({ status: "succeeded" });
    await expect(stripeTransactionRepository.findAffiliateCommissionBySource(payment.id, { bonus: true })).resolves.toMatchObject({
      status: "pending",
      amount: 500,
      amountRefunded: 0
    });
    expect(topUpWallet).toHaveBeenCalledExactlyOnceWith(
      500,
      expect.anything(),
      expect.objectContaining({ payment: expect.objectContaining({ transactionId: commission?.id }) })
    );
    const [recheck] = await findJobRows(SyncAffiliateCommission[JOB_NAME], { data: { transactionId: payment.id, trigger: "bonus_usage" } });
    expect(new Date(recheck.start_after).getTime()).toBeGreaterThanOrEqual(addDays(releaseStartedAt, 1).getTime());
    expect(new Date(recheck.start_after).getTime()).toBeLessThanOrEqual(addDays(releaseEndedAt, 1).getTime());
  });

  async function setup(input: { paymentAmount?: number; paymentAmountRefunded?: number; paymentStatus?: "succeeded" | "pending" } = {}) {
    const { enqueue, startWorkers } = await jobWorkers();
    const payer = await seedUser();
    const { user: affiliateUser, wallet: affiliateWallet, address } = await seedUserWithWallet();
    const affiliate = await container.resolve(AffiliateRepository).create({
      userId: affiliateUser.id,
      code: faker.string.alpha({ length: 8, casing: "lower" }),
      approvedAt: new Date(),
      approvedBy: "ops@akash.network"
    });
    await container.resolve(ReferralRepository).createIfAbsent({ referredUserId: payer.id, affiliateId: affiliate.id });
    const payment = await createPayment({
      userId: payer.id,
      status: input.paymentStatus,
      amount: input.paymentAmount,
      amountRefunded: input.paymentAmountRefunded
    });
    const topUpWallet = vi.spyOn(container.resolve(RefillService), "topUpWallet").mockResolvedValue({ walletId: affiliateWallet.id, address });
    const reduceWalletBalance = vi.spyOn(container.resolve(RefillService), "reduceWalletBalance").mockResolvedValue({ shortfallCents: 0 });

    async function syncCommissionOf(transactionId: string, trigger: Exclude<AffiliateCommissionSyncTrigger, "release"> = "settlement") {
      await enqueue(new SyncAffiliateCommission({ transactionId, trigger }));
      await startWorkers();
      await expectJobCompleted(SyncAffiliateCommission[JOB_NAME], { data: { transactionId, trigger } });
    }

    async function releaseCommissionOf(transactionId: string) {
      const releaseJob = { data: { transactionId, trigger: "release" } };
      await makeJobDue(SyncAffiliateCommission[JOB_NAME], releaseJob);
      await startWorkers();
      await expectJobCompleted(SyncAffiliateCommission[JOB_NAME], releaseJob);
    }

    async function creditCommissionOf(transactionId: string) {
      const stripeTransactionRepository = container.resolve(StripeTransactionRepository);
      await syncCommissionOf(transactionId);
      const held = await stripeTransactionRepository.findAffiliateCommissionBySource(transactionId, { bonus: false });
      await stripeTransactionRepository.updateById(held!.id, { createdAt: subDays(new Date(), 31) });
      await releaseCommissionOf(transactionId);

      return (await stripeTransactionRepository.findById(held!.id))!;
    }

    return {
      payer,
      affiliate,
      affiliateUser,
      affiliateWallet,
      payment,
      topUpWallet,
      reduceWalletBalance,
      syncCommissionOf,
      releaseCommissionOf,
      creditCommissionOf
    };
  }

  async function createPayment(input: {
    userId: string;
    organizationId?: string;
    status?: "succeeded" | "pending";
    amount?: number;
    amountRefunded?: number;
    creditStatus?: "landed" | "pending";
  }) {
    const payment = await container.resolve(StripeTransactionRepository).create({
      userId: input.userId,
      organizationId: input.organizationId ?? (await seedPersonalOrganizationIdOf(input.userId)),
      type: "payment_intent",
      status: input.status ?? "succeeded",
      amount: input.amount ?? 10000,
      amountRefunded: input.amountRefunded ?? 0,
      currency: "usd"
    });
    await seedPaymentCredit({ transactionId: payment.id, status: input.creditStatus ?? "landed" });

    return payment;
  }
});
