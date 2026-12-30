import { faker } from "@faker-js/faker";
import { setTimeout as delay } from "node:timers/promises";
import { container } from "tsyringe";
import { afterEach, describe, expect, it, type MockInstance, vi } from "vitest";

import { SyncAffiliateCommissionHandler } from "@src/affiliate/services/affiliate-commission/sync-affiliate-commission.handler";
import type { AccountDepositMessage } from "@src/billing/lib/spending-messages/spending-messages";
import { type StripeTransactionOutput, StripeTransactionRepository } from "@src/billing/repositories";
import { PaymentCreditRepository } from "@src/billing/repositories/payment-credit/payment-credit.repository";
import { BalancesService } from "@src/billing/services/balances/balances.service";
import { TxOutcomeUnknownError } from "@src/billing/services/external-signer-http-sdk/tx-outcome.error";
import { ManagedSignerService } from "@src/billing/services/managed-signer/managed-signer.service";
import { ManagedUserWalletService } from "@src/billing/services/managed-user-wallet/managed-user-wallet.service";
import { ReconcileDeploymentAllowanceHandler } from "@src/billing/services/reconcile-deployment-allowance/reconcile-deployment-allowance.handler";
import { ReconcileDeploymentAllowance } from "@src/billing/services/reconcile-deployment-allowance/reconcile-deployment-allowance.job";
import { ReconcileDeploymentDepositHandler } from "@src/billing/services/reconcile-deployment-deposit/reconcile-deployment-deposit.handler";
import { RpcMessageService } from "@src/billing/services/rpc-message-service/rpc-message.service";
import { StripeTransactionService } from "@src/billing/services/stripe-transaction/stripe-transaction.service";
import { TxManagerService } from "@src/billing/services/tx-manager/tx-manager.service";
import { TxPresenceService } from "@src/chain/services/tx-presence/tx-presence.service";
import { JOB_NAME } from "@src/core";
import { AnalyticsService } from "@src/core/services/analytics/analytics.service";
import { PAYMENT_CREDIT_UNDECIDED_ERROR_CODE, PaymentCreditService } from "./payment-credit.service";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { seedPersonalOrganizationIdOf, seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { deleteQueuedJobs, findJobRows, useJobWorkers } from "@test/services/job-queue-harness";

const CHECK = ReconcileDeploymentAllowance[JOB_NAME];

const jobWorkers = useJobWorkers(() => [
  container.resolve(ReconcileDeploymentAllowanceHandler),
  container.resolve(SyncAffiliateCommissionHandler),
  container.resolve(ReconcileDeploymentDepositHandler)
]);

describe(PaymentCreditService.name, () => {
  const paidCents = 100_00;
  const bonusCents = 10_00;
  const initialLimit = 500_000_000;

  afterEach(async () => {
    vi.restoreAllMocks();
    await deleteQueuedJobs(CHECK);
  });

  it("has the landed grant checked for what it overwrote since the allowance was read", async () => {
    const { chain, wallet, settle } = await setup();

    await settle();

    expect(await findJobRows(CHECK, { singletonKey: `${CHECK}.GRANT_HASH.0`, state: "created" })).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({
          wallet: { id: wallet.id, address: wallet.address },
          write: expect.objectContaining({ txHash: "GRANT_HASH", readHeight: chain.height, readLimit: initialLimit }),
          adjustment: 0,
          round: 0
        })
      })
    ]);
  });

  describe("when a settlement fails after its credit landed and Stripe redelivers it", () => {
    it.each([
      {
        failure: "the fee allowance is refused",
        failAfterGrant: ({ authorizeSpending }: ChainFakes) => authorizeSpending.mockRejectedValueOnce(new Error("fee tx failed"))
      },
      {
        failure: "the wallet's limits cannot be read back",
        failAfterGrant: ({ refreshUserWalletLimits }: ChainFakes) => refreshUserWalletLimits.mockRejectedValueOnce(new Error("rest unavailable"))
      }
    ])("credits the payment and its bonus once in total when $failure", async ({ failAfterGrant }) => {
      const { chain, fakes, transaction, settle, findCredit } = await setup();
      failAfterGrant(fakes);

      await expect(settle()).rejects.toThrow();
      expect(await findTransactionStatus(transaction.id)).toBe("pending");

      await settle();

      expect(fakes.grant).toHaveBeenCalledTimes(1);
      expect(chain.limit).toBe(initialLimit + (paidCents + bonusCents) * 10000);
      expect(await container.resolve(StripeTransactionRepository).findById(transaction.id)).toMatchObject({ status: "succeeded", bonusAmount: bonusCents });
      expect(await findCredit()).toMatchObject({ status: "landed", amount: paidCents + bonusCents, txHash: "GRANT_HASH" });
    });

    it("leaves credit spent before the redelivery spent", async () => {
      const { chain, fakes, settle } = await setup();
      fakes.refreshUserWalletLimits.mockRejectedValueOnce(new Error("rest unavailable"));
      const spent = 30_000_000;

      await expect(settle()).rejects.toThrow();
      chain.limit -= spent;
      await settle();

      expect(fakes.grant).toHaveBeenCalledTimes(1);
      expect(chain.limit).toBe(initialLimit + (paidCents + bonusCents) * 10000 - spent);
    });

    it("grants the first-purchase bonus once when the person pays again before the redelivery", async () => {
      const { chain, fakes, settle, findCredit, createPurchase, settlePurchase } = await setup();
      fakes.refreshUserWalletLimits.mockRejectedValueOnce(new Error("rest unavailable"));

      await expect(settle()).rejects.toThrow();
      const secondPurchase = await createPurchase();
      await settlePurchase(secondPurchase);
      await settle();

      expect(chain.limit).toBe(initialLimit + (paidCents + bonusCents + paidCents) * 10000);
      expect(await findCredit()).toMatchObject({ status: "landed", bonusAmount: bonusCents });
      expect(await container.resolve(StripeTransactionRepository).findById(secondPurchase.id)).toMatchObject({ status: "succeeded", bonusAmount: 0 });
    });
  });

  describe("when the signer cannot tell whether the grant landed", () => {
    it("refuses the redelivery until the grant's hash shows it landed, then settles without granting again", async () => {
      const { chain, fakes, transaction, settle, findCredit } = await setup();
      fakes.grant.mockImplementationOnce(async (_signer, { limit }) => {
        chain.limit = limit;
        throw new TxOutcomeUnknownError("UNDECIDED_HASH");
      });

      await expect(settle()).rejects.toBeInstanceOf(TxOutcomeUnknownError);
      expect(await findCredit()).toMatchObject({ status: "pending", txHash: "UNDECIDED_HASH" });

      fakes.findTx.mockResolvedValueOnce(null);
      await expect(settle()).rejects.toMatchObject({ status: 503, errorCode: PAYMENT_CREDIT_UNDECIDED_ERROR_CODE });

      fakes.findTx.mockResolvedValueOnce({ hash: "UNDECIDED_HASH", code: 0, height: 1, rawLog: "" });
      await settle();

      expect(fakes.grant).toHaveBeenCalledTimes(1);
      expect(chain.limit).toBe(initialLimit + (paidCents + bonusCents) * 10000);
      expect(await findTransactionStatus(transaction.id)).toBe("succeeded");
      expect(await findCredit()).toMatchObject({ status: "landed", txHash: "UNDECIDED_HASH" });
    });
  });

  describe("when a deployment deposit overlaps the credit", () => {
    const deposited = 120_000_000;

    it("holds back a deposit that starts while the credit is being granted, so both count", async () => {
      const { chain, fakes, settle, deposit } = await setup();
      const granting = pauseOnce(fakes.grant);

      const settled = settle();
      await granting.started;
      const landed = deposit(deposited);
      await delay(300);
      granting.resume();
      await Promise.all([settled, landed]);

      expect(chain.limit).toBe(initialLimit + (paidCents + bonusCents) * 10000 - deposited);
    });

    it("waits for a deposit already being signed before it reads the allowance, so both count", async () => {
      const { chain, fakes, settle, deposit } = await setup();
      const signing = pauseOnce(fakes.signDerived);
      const granting = pauseOnce(fakes.grant);

      const landed = deposit(deposited);
      await signing.started;
      const settled = settle();
      await delay(300);
      signing.resume();
      await landed;
      granting.resume();
      await settled;

      expect(chain.limit).toBe(initialLimit + (paidCents + bonusCents) * 10000 - deposited);
    });
  });

  function pauseOnce(spy: MockInstance<(...args: any[]) => Promise<any>>) {
    const run = spy.getMockImplementation()!;
    const started = Promise.withResolvers<void>();
    const resumed = Promise.withResolvers<void>();
    spy.mockImplementationOnce(async (...args) => {
      started.resolve();
      await resumed.promise;
      return await run(...args);
    });

    return { started: started.promise, resume: () => resumed.resolve() };
  }

  type ChainFakes = Awaited<ReturnType<typeof setup>>["fakes"];

  async function findTransactionStatus(transactionId: string) {
    return (await container.resolve(StripeTransactionRepository).findById(transactionId))?.status;
  }

  async function setup() {
    await jobWorkers();
    const { user, wallet } = await seedUserWithWallet({ activatedAt: new Date() });
    const createPurchase = async () =>
      container.resolve(StripeTransactionRepository).create({
        userId: user.id,
        organizationId: await seedPersonalOrganizationIdOf(user.id),
        type: "payment_intent",
        status: "pending",
        amount: paidCents,
        currency: "usd"
      });
    const transaction = await createPurchase();
    const chain = { limit: initialLimit, height: faker.number.int({ min: 1_000, max: 1_000_000 }) };
    const balancesService = container.resolve(BalancesService);
    const managedUserWalletService = container.resolve(ManagedUserWalletService);

    vi.spyOn(container.resolve(AnalyticsService), "track").mockReturnValue(undefined);
    vi.spyOn(balancesService, "retrieveDeploymentLimitAtLatestHeight").mockImplementation(async () => ({ limit: chain.limit, height: chain.height }));
    const fakes = {
      refreshUserWalletLimits: vi.spyOn(balancesService, "refreshUserWalletLimits").mockResolvedValue(undefined),
      authorizeSpending: vi.spyOn(managedUserWalletService, "authorizeSpending").mockResolvedValue(undefined),
      grant: vi.spyOn(managedUserWalletService, "authorizeDeploymentSpendingOnly").mockImplementation(async (_signer, { limit }) => {
        chain.limit = limit;
        return { code: 0, hash: "GRANT_HASH", rawLog: "" };
      }),
      signDerived: vi.spyOn(container.resolve(TxManagerService), "signAndBroadcastWithDerivedWallet").mockImplementation(async (_walletId, [message]) => {
        chain.limit -= Number((message as AccountDepositMessage).value.deposit!.amount!.amount);
        return { code: 0, hash: "DEPOSIT_HASH", rawLog: "" };
      }),
      findTx: vi.spyOn(container.resolve(TxPresenceService), "findTx").mockResolvedValue(null)
    };
    vi.spyOn(container.resolve(TxManagerService), "getFundingWalletAddress").mockResolvedValue(createAkashAddress());

    const deposit = (amount: number) => {
      const owner = wallet.address!;
      const dseq = faker.number.int({ min: 1, max: 1_000_000 });
      const message = container.resolve(RpcMessageService).getDepositDeploymentMsg({ dseq, amount, denom: "uact", owner, signer: owner });

      return container.resolve(ManagedSignerService).executeDerivedTx(wallet.id, [message]);
    };

    const settlePurchase = (purchase: StripeTransactionOutput) =>
      container.resolve(StripeTransactionService).settleSucceededTransaction({
        transactionId: purchase.id,
        chargeId: undefined,
        paymentMethodType: "card",
        cardBrand: undefined,
        cardLast4: undefined,
        receiptUrl: undefined,
        stripePaymentIntentId: `pi_${faker.string.alphanumeric(24)}`,
        paymentAmount: paidCents,
        customerUserId: user.id,
        eventDescription: "payment_intent redelivered",
        isAutoRecharge: false
      });
    const settle = () => settlePurchase(transaction);
    const findCredit = () => container.resolve(PaymentCreditRepository).findByTransactionId(transaction.id);

    return { chain, wallet, fakes, transaction, settle, deposit, findCredit, createPurchase, settlePurchase };
  }
});
