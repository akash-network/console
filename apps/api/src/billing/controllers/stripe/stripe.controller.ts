import { HTTPException } from "hono/http-exception";
import assert from "http-assert";
import { inject, singleton } from "tsyringe";
import type { infer as ZodInfer } from "zod";

import { AuthService, Protected } from "@src/auth/services/auth.service";
import type { StripePricesOutputResponse } from "@src/billing";
import type {
  PaymentMethodMarkAsDefaultInput,
  PaymentMethodResponse,
  PaymentMethodsResponse,
  PaymentRefusalsResponse,
  SetupIntentQuery,
  SetupIntentResponse
} from "@src/billing/http-schemas/stripe.schema";
import {
  ApplyCouponRequest,
  ConfirmPaymentRequest,
  ConfirmPaymentResponse,
  CustomerTransactionsCsvExportQuerySchema,
  Transaction
} from "@src/billing/http-schemas/stripe.schema";
import type { StripeTransactionOutput } from "@src/billing/repositories";
import { UserWalletRepository } from "@src/billing/repositories";
import { AutoReloadPauseService } from "@src/billing/services/auto-reload-pause/auto-reload-pause.service";
import { CouponRedemptionService } from "@src/billing/services/coupon-redemption/coupon-redemption.service";
import { CustomerService } from "@src/billing/services/customer/customer.service";
import { billingOwnerOf, isPayingPayer, type Payer } from "@src/billing/services/payer/payer";
import { PayerService } from "@src/billing/services/payer/payer.service";
import { PaymentMethodService } from "@src/billing/services/payment-method/payment-method.service";
import { PaymentRefusalService } from "@src/billing/services/payment-refusal/payment-refusal.service";
import { StripeService } from "@src/billing/services/stripe/stripe.service";
import { StripeErrorService } from "@src/billing/services/stripe-error/stripe-error.service";
import { StripeTransactionService } from "@src/billing/services/stripe-transaction/stripe-transaction.service";
import { TopUpService } from "@src/billing/services/top-up/top-up.service";
import { TransactionReportingService } from "@src/billing/services/transaction-reporting/transaction-reporting.service";
import { TrialActivationJobService } from "@src/billing/services/trial-activation-job/trial-activation-job.service";
import { WalletSettingService } from "@src/billing/services/wallet-settings/wallet-settings.service";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { AccountStatusGuard } from "@src/user/services/account-status-guard/account-status-guard.service";
import { SanctionedRegionScreeningService } from "@src/user/services/sanctioned-region-screening/sanctioned-region-screening.service";

@singleton()
export class StripeController {
  private readonly logger: ReturnType<CreateLogger>;

  constructor(
    private readonly stripe: StripeService,
    private readonly stripeTransaction: StripeTransactionService,
    private readonly topUpService: TopUpService,
    private readonly authService: AuthService,
    private readonly stripeErrorService: StripeErrorService,
    private readonly userWalletRepository: UserWalletRepository,
    private readonly trialActivationJobService: TrialActivationJobService,
    private readonly transactionReporting: TransactionReportingService,
    private readonly paymentMethodService: PaymentMethodService,
    private readonly couponRedemptionService: CouponRedemptionService,
    private readonly customerService: CustomerService,
    private readonly walletSettingService: WalletSettingService,
    private readonly autoReloadPauseService: AutoReloadPauseService,
    private readonly payerService: PayerService,
    private readonly paymentRefusalService: PaymentRefusalService,
    private readonly sanctionedRegionScreeningService: SanctionedRegionScreeningService,
    private readonly accountStatusGuard: AccountStatusGuard,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.logger = createLogger({ context: StripeController.name });
  }

  @Protected([{ action: "read", subject: "StripePayment" }])
  async findPrices(): Promise<StripePricesOutputResponse> {
    return { data: await this.stripe.findPrices() };
  }

  @Protected([{ action: "create", subject: "StripePayment" }])
  async createSetupIntent({ cardOnly }: SetupIntentQuery): Promise<SetupIntentResponse> {
    const payer = await this.payerService.getCurrentPayer();
    const screenedUser = await this.sanctionedRegionScreeningService.screen(payer.user, "checkout");

    if (payer.user.accountStatus === "active") await this.accountStatusGuard.assertMaySpend(screenedUser);

    const stripeCustomerId = await this.customerService.getStripeCustomerId(payer);
    await this.paymentRefusalService.assertMayAddPaymentMethod(stripeCustomerId);
    const isFreeTrial = !payer.team && ((await this.userWalletRepository.findOneUsedBy(payer.user.id))?.isTrialing ?? true);

    const setupIntent = await this.stripe.createSetupIntent(stripeCustomerId, { isFreeTrial, isCardOnly: cardOnly });
    return { data: { clientSecret: setupIntent.client_secret } };
  }

  @Protected([{ action: "update", subject: "PaymentMethod" }])
  async markAsDefault(input: PaymentMethodMarkAsDefaultInput): Promise<void> {
    const { ability } = this.authService;
    const payer = await this.payerService.getCurrentPayingPayer();

    await this.paymentMethodService.markPaymentMethodAsDefault(input.data.id, payer, ability);
    await this.#resumeAutoReloadAfterDefaultChange(payer);
  }

  /**
   * The new default card is already stored, so a failed resume must not fail the request. The wallet
   * stays paused until the next payment method change, and the user can still turn auto top-up off
   * and on again to lift it.
   */
  async #resumeAutoReloadAfterDefaultChange(payer: Payer): Promise<void> {
    try {
      await this.autoReloadPauseService.resume(billingOwnerOf(payer));
    } catch (error) {
      this.logger.error({ event: "AUTO_RELOAD_RESUME_AFTER_DEFAULT_CHANGE_FAILED", userId: payer.user.id, error });
    }
  }

  @Protected([{ action: "read", subject: "PaymentMethod" }])
  async getDefaultPaymentMethod(): Promise<PaymentMethodResponse> {
    const { ability } = this.authService;
    const payer = await this.payerService.getCurrentPayer();

    if (!isPayingPayer(payer)) {
      throw new HTTPException(404, {
        message: "PaymentMethod not found",
        cause: "User does not have a Stripe customer ID"
      });
    }

    const paymentMethod = await this.paymentMethodService.getDefaultPaymentMethod(payer, ability);

    assert(paymentMethod, 404, "PaymentMethod not found");

    return { data: paymentMethod };
  }

  @Protected([{ action: "read", subject: "PaymentMethod" }])
  async getPaymentMethods(): Promise<PaymentMethodsResponse> {
    const payer = await this.payerService.getCurrentPayer();

    if (isPayingPayer(payer)) {
      const paymentMethods = await this.paymentMethodService.getPaymentMethods(payer, this.authService.ability);
      return { data: paymentMethods };
    }

    return { data: [] };
  }

  @Protected([{ action: "read", subject: "PaymentMethod" }])
  async getPaymentRefusals(): Promise<PaymentRefusalsResponse> {
    const payer = await this.payerService.getCurrentPayer();

    if (!isPayingPayer(payer)) {
      return { data: { refusedPaymentMethodIds: [], pausedUntil: null } };
    }

    const { refusedPaymentMethodIds, pausedUntil } = await this.paymentRefusalService.findRecentRefusals(payer.stripeCustomerId);
    return { data: { refusedPaymentMethodIds, pausedUntil: pausedUntil?.toISOString() ?? null } };
  }

  @Protected([{ action: "create", subject: "StripePayment" }])
  async confirmPayment(params: ConfirmPaymentRequest["data"]): Promise<ConfirmPaymentResponse> {
    const payer = await this.payerService.getCurrentPayingPayer();

    try {
      const data = await this.topUpService.topUp(payer, {
        amount: params.amount,
        paymentMethodId: params.paymentMethodId,
        idempotencyKey: params.idempotencyKey,
        awaitResolved: params.awaitResolved
      });

      return { data };
    } catch (error) {
      if (this.stripeErrorService.isKnownError(error, "payment")) {
        throw this.stripeErrorService.toAppError(error, "payment");
      }

      throw error;
    }
  }

  @Protected([{ action: "create", subject: "StripePayment" }])
  async applyCoupon(params: ApplyCouponRequest["data"]): Promise<{
    data: {
      amountAdded?: number;
      transactionId?: string;
      transactionStatus?: StripeTransactionOutput["status"];
      error?: { message: string };
    };
  }> {
    assert(params.couponId, 400, "Coupon ID is required");
    assert(params.userId, 400, "User ID is required");

    const payer = await this.payerService.getCurrentPayer();

    if (!payer.team) {
      const userWallet = await this.userWalletRepository.findOneUsedBy(payer.user.id);
      await this.trialActivationJobService.assertActivated({ userId: payer.user.id, activatedAt: userWallet?.activatedAt });
    }

    try {
      const result = await this.couponRedemptionService.redeemCoupon(payer, params.couponId);

      if (params.awaitResolved) {
        const transaction = await this.stripeTransaction.resolveTransaction(result.transactionId);
        return { data: { amountAdded: result.amountAdded, transactionId: result.transactionId, transactionStatus: transaction.status } };
      }

      return {
        data: { amountAdded: result.amountAdded, transactionId: result.transactionId, transactionStatus: result.transactionStatus }
      };
    } catch (error: unknown) {
      if (this.stripeErrorService.isKnownError(error, "coupon")) {
        return { data: this.stripeErrorService.toCouponResponseError(error) };
      }

      throw error;
    }
  }

  @Protected([{ action: "delete", subject: "StripePayment" }])
  async removePaymentMethod(paymentMethodId: string): Promise<void> {
    const payer = await this.payerService.getCurrentPayingPayer();

    try {
      // Verify payment method ownership
      const paymentMethod = await this.stripe.retrievePaymentMethod(paymentMethodId);
      const customerId = typeof paymentMethod.customer === "string" ? paymentMethod.customer : paymentMethod.customer?.id;
      assert(customerId === payer.stripeCustomerId, 403, "Payment method does not belong to the user");

      const wasDefault = await this.paymentMethodService.isDefaultPaymentMethod(paymentMethodId, billingOwnerOf(payer));

      await this.stripe.detachPaymentMethod(paymentMethodId);

      if (wasDefault) {
        await this.#disableAutoReloadAfterDefaultRemoval(payer);
      }
    } catch (error: unknown) {
      if (this.stripeErrorService.isKnownError(error, "payment")) {
        throw this.stripeErrorService.toAppError(error, "payment");
      }

      throw error;
    }
  }

  /**
   * The Stripe detach already succeeded and can't be replayed (a retry 403s on the now customer-less
   * method), so a failed auto reload disable must not fail the request. The stale "enabled with no
   * default card" state self-heals on the next default payment method read.
   */
  async #disableAutoReloadAfterDefaultRemoval(payer: Payer): Promise<void> {
    try {
      await this.walletSettingService.disableAutoReload(payer.user.id);
    } catch (error) {
      this.logger.error({ event: "AUTO_RELOAD_DISABLE_AFTER_REMOVAL_FAILED", userId: payer.user.id, error });
    }
  }

  @Protected([{ action: "read", subject: "StripePayment" }])
  async getCustomerTransactions(options?: {
    limit?: number;
    offset?: number;
    startDate?: string;
    endDate?: string;
  }): Promise<{ data: { transactions: Transaction[]; totalCount: number; hasMore: boolean } }> {
    const payer = await this.payerService.getCurrentPayer();

    const response = await this.transactionReporting.getCustomerTransactions(billingOwnerOf(payer), options);
    return { data: response };
  }

  @Protected([{ action: "read", subject: "StripePayment" }])
  async exportTransactionsCsvStream(options: ZodInfer<typeof CustomerTransactionsCsvExportQuerySchema>): Promise<AsyncIterable<string>> {
    const payer = await this.payerService.getCurrentPayer();

    return this.transactionReporting.exportTransactionsCsvStream(billingOwnerOf(payer), options);
  }

  @Protected([{ action: "create", subject: "StripePayment" }])
  async validatePaymentMethodAfter3DS({
    data: { paymentMethodId, paymentIntentId }
  }: {
    data: { paymentMethodId: string; paymentIntentId: string };
  }): Promise<{ success: boolean }> {
    const { stripeCustomerId } = await this.payerService.getCurrentPayer();

    assert(stripeCustomerId, 400, "Payment method is not configured for this user");

    try {
      // Verify payment method ownership
      const paymentMethod = await this.stripe.retrievePaymentMethod(paymentMethodId);
      const customerId = typeof paymentMethod.customer === "string" ? paymentMethod.customer : paymentMethod.customer?.id;
      assert(customerId === stripeCustomerId, 403, "Payment method does not belong to the user");

      return await this.paymentMethodService.validatePaymentMethodAfter3DS(stripeCustomerId, paymentMethodId, paymentIntentId);
    } catch (error: unknown) {
      if (this.stripeErrorService.isKnownError(error, "payment")) {
        throw this.stripeErrorService.toAppError(error, "payment");
      }

      throw error;
    }
  }
}
