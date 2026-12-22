import type { LoggerService } from "@akashnetwork/logging";
import { ConstantBackoff, handleWhenResult, retry, TaskCancelledError, timeout, TimeoutStrategy, wrap } from "cockatiel";
import assert from "http-assert";
import createError, { isHttpError } from "http-errors";
import Stripe from "stripe";
import { inject, singleton } from "tsyringe";

import {
  type DeletedPaymentReversal,
  ReverseDeletedPaymentCommission
} from "@src/affiliate/services/affiliate-commission/reverse-deleted-payment-commission.job";
import { type AffiliateCommissionSyncTrigger, SyncAffiliateCommission } from "@src/affiliate/services/affiliate-commission/sync-affiliate-commission.job";
import { FundDrainingDeploymentsCommand } from "@src/billing/commands/fund-draining-deployments.command";
import { IssueCardPaymentInvoiceCommand } from "@src/billing/commands/issue-card-payment-invoice.command";
import type { CreditsAdded } from "@src/billing/events/credits-added";
import type { FirstPurchaseBonusWindowOpened } from "@src/billing/events/first-purchase-bonus-window-opened";
import { PaymentIntentResult } from "@src/billing/http-schemas/stripe.schema";
import { CARD_DECLINED_ERROR_CODE } from "@src/billing/lib/card-decline/card-decline";
import { organizationAnalyticsProperties } from "@src/billing/lib/organization-analytics/organization-analytics";
import { STRIPE_CLIENT } from "@src/billing/providers/stripe-client.provider";
import {
  SETTLED_TRANSACTION_STATUSES,
  StripeTransactionInput,
  StripeTransactionOutput,
  StripeTransactionRepository,
  TRIAL_PRESERVING_TRANSACTION_TYPES
} from "@src/billing/repositories";
import {
  CancelAbandonedAuthentication,
  cancelAbandonedAuthenticationOptionsFor
} from "@src/billing/services/abandoned-authentication/cancel-abandoned-authentication.job";
import { FirstPurchaseBonusService } from "@src/billing/services/first-purchase-bonus/first-purchase-bonus.service";
import { PayerService, type StripeCustomerOwner } from "@src/billing/services/payer/payer.service";
import { PaymentCreditService } from "@src/billing/services/payment-credit/payment-credit.service";
import { ORGANIZATION_DELETED_ERROR_CODE, RefillService, type ToppedUpWallet, type WalletPayer } from "@src/billing/services/refill/refill.service";
import { STRIPE_CURRENCY } from "@src/billing/services/stripe/stripe.service";
import { IDEMPOTENCY_KEY_MISMATCH_ERROR_MESSAGE, PAYMENT_IN_PROGRESS_ERROR_MESSAGE } from "@src/billing/services/stripe-error/stripe-error.service";
import { type CreateLogger, LOGGER_FACTORY, WithTransaction } from "@src/core";
import { AnalyticsService } from "@src/core/services/analytics/analytics.service";
import { DomainEventsService } from "@src/core/services/domain-events/domain-events.service";
import { JobQueueService } from "@src/core/services/job-queue/job-queue.service";
import { TimerService } from "@src/core/services/timer/timer.service";
import { TxService } from "@src/core/services/tx/tx.service";
import { type OrganizationOutput, OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";

/**
 * A granted first-purchase bonus that the webhook dispatcher turns into a {@link FirstPurchaseBonusGranted}
 * domain event once the settling transaction has committed. Returned only when a bonus was actually granted.
 */
export interface FirstPurchaseBonusGrant {
  userId: string;
  bonusAmountCents: number;
  paidAmountCents: number;
}

/**
 * Marks a Stripe PaymentIntent created by the automatic wallet-balance reload job. The settlement path
 * reads it to tell an automatic recharge from a manual "Add Funds" charge so only automatic ones notify.
 */
export const AUTO_RECHARGE_METADATA_KEY = "auto_recharge";

const CARD_DECLINED_MESSAGE = "Payment method was declined. Please try a different card.";

const PAYMENT_FAILED_MESSAGE = "Payment failed";

export const REFUND_BEFORE_CREDIT_ERROR_CODE = "refund_before_credit";

export const REFUND_FAILED_ERROR_CODE = "refund_failed";

export const PAYMENT_PARTLY_REFUNDED_ERROR_CODE = "payment_partly_refunded";

const CHARGE_ALREADY_REFUNDED_STRIPE_CODE = "charge_already_refunded";

/** A prevented dispute never becomes a chargeback, so it has no outcome for the affiliate commission to wait for. */
const PREVENTED_DISPUTE_STATUS = "prevented" satisfies Stripe.Dispute.Status;

/** A dispute in any other status still awaits its outcome. */
const DECIDED_DISPUTE_STATUSES = new Set<Stripe.Dispute.Status>([PREVENTED_DISPUTE_STATUS, "won", "lost", "warning_closed"]);

/** Without both, an issuer that wants 3DS leaves the intent stalled in requires_action instead of declining it. */
const OFF_SESSION_CHARGE_OPTIONS = { off_session: true, error_on_requires_action: true } as const satisfies Pick<
  Stripe.PaymentIntentCreateParams,
  "off_session" | "error_on_requires_action"
>;

/** A failed challenge leaves the intent in requires_payment_method, where the customer could still retry it. */
const UNFINISHED_AUTHENTICATION_STATUSES = new Set<Stripe.PaymentIntent.Status>(["requires_action", "requires_confirmation", "requires_payment_method"]);

/** A replay that finds no decline on the intent hands this reason to the customer, so only a message written for them is kept. */
function customerFacingFailureReason(error: unknown): string {
  if (error instanceof Stripe.errors.StripeCardError || (isHttpError(error) && error.expose)) return error.message;
  return PAYMENT_FAILED_MESSAGE;
}

/** The Stripe account is shared, so a payment that names no transaction row came from another product, a subscription or the Dashboard. */
export function isCreatedByConsole(paymentIntent: Pick<Stripe.PaymentIntent, "metadata">): boolean {
  return !!paymentIntent.metadata?.internal_transaction_id;
}

/** The decline code lets the reload job tell a card it can retry from one the issuer will never approve. */
function declineCodeOf(paymentIntent: Stripe.PaymentIntent): { declineCode?: string } {
  const declineCode = paymentIntent.last_payment_error?.decline_code;
  return declineCode ? { declineCode } : {};
}

/**
 * A settled automatic recharge that the webhook dispatcher turns into an {@link AutoRechargeSucceeded} domain
 * event once the settling transaction has committed. Present only when a real charge was credited on this
 * delivery, so retries and replays never notify twice.
 */
export interface AutoRechargeSuccess {
  userId: string | null;
  transactionId: string;
  amountCents: number;
  walletId?: number;
}

/**
 * What a webhook settlement produced, for the dispatcher to publish after the transaction commits.
 * Each field is absent when its event should not fire.
 */
export interface SettlementOutcome {
  bonusGrant?: FirstPurchaseBonusGrant;
  bonusWindowOpened?: FirstPurchaseBonusWindowOpened["data"];
  autoRecharge?: AutoRechargeSuccess;
  creditsAdded?: CreditsAdded["data"];
}

/** The payer is read off the transaction row, never from who is acting now. */
function payerOf(transaction: StripeTransactionOutput, actingUserId: string | null | undefined, team: OrganizationOutput | undefined): WalletPayer {
  return { userId: actingUserId ?? transaction.userId, organizationId: transaction.organizationId, team };
}

/**
 * How a reused idempotency key should react when the requested amount differs from the amount
 * recorded on its transaction row. `reject` treats it as a definitive client error; `tolerate`
 * proceeds with the recorded amount.
 */
export type OnAmountMismatch = "reject" | "tolerate";

@singleton()
export class StripeTransactionService {
  /**
   * Statuses that should be applied later via Stripe webhooks. Both map to transaction status
   * "succeeded", and writing that from the request path would make the webhook's
   * `status !== "succeeded"` guard skip crediting the wallet: the customer would be charged
   * without ever receiving credits.
   */
  readonly #DEFERRED_STATUSES = new Set<Stripe.PaymentIntent.Status>(["succeeded", "requires_capture"]);

  private static readonly TERMINAL_TRANSACTION_STATUSES: Set<StripeTransactionOutput["status"]> = new Set(["succeeded", "failed", "refunded", "canceled"]);

  private readonly loggerService: LoggerService;

  constructor(
    @inject(STRIPE_CLIENT) private readonly stripe: Stripe,
    private readonly stripeTransactionRepository: StripeTransactionRepository,
    private readonly refillService: RefillService,
    private readonly firstPurchaseBonusService: FirstPurchaseBonusService,
    private readonly timerService: TimerService,
    private readonly payerService: PayerService,
    private readonly domainEventsService: DomainEventsService,
    private readonly jobQueueService: JobQueueService,
    private readonly analyticsService: AnalyticsService,
    private readonly organizationRepository: OrganizationRepository,
    private readonly paymentCreditService: PaymentCreditService,
    private readonly txService: TxService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.loggerService = createLogger({ context: StripeTransactionService.name });
  }

  /** A replay of this attempt key resolves to the payment already recorded for it rather than starting a new charge. */
  async hasRecordedPayment(userId: string, idempotencyKey: string): Promise<boolean> {
    const transaction = await this.stripeTransactionRepository.findOneBy({ stripeIdempotencyKey: idempotencyKey, userId });
    return !!transaction && (!!transaction.stripePaymentIntentId || SETTLED_TRANSACTION_STATUSES.has(transaction.status));
  }

  async createPaymentIntent(params: {
    userId: string | null;
    organizationId?: string;
    customer: string;
    payment_method: string;
    amount: number;
    confirm: boolean;
    offSession?: boolean;
    metadata?: Record<string, string>;
    idempotencyKey?: string;
    onAmountMismatch: OnAmountMismatch;
  }): Promise<PaymentIntentResult> {
    const amountInCents = Math.round(params.amount * 100);

    if (!params.idempotencyKey) {
      const transaction = await this.stripeTransactionRepository.create({
        userId: params.userId,
        organizationId: params.organizationId,
        type: "payment_intent",
        status: "created",
        amount: amountInCents,
        currency: STRIPE_CURRENCY
      });

      return await this.#chargePaymentIntent(transaction, params);
    }

    const { transaction, isNew } = await this.stripeTransactionRepository.findOrCreateByIdempotencyKey({
      userId: params.userId,
      organizationId: params.organizationId,
      type: "payment_intent",
      status: "created",
      amount: amountInCents,
      currency: STRIPE_CURRENCY,
      stripeIdempotencyKey: params.idempotencyKey
    });

    if (isNew) {
      return await this.#chargePaymentIntent(transaction, params);
    }

    this.loggerService.info({
      event: "PAYMENT_INTENT_KEY_REUSED",
      transactionId: transaction.id,
      status: transaction.status,
      hasPaymentIntent: !!transaction.stripePaymentIntentId
    });

    this.#ensureReusedKeyAmountConsistency(transaction, amountInCents, params.onAmountMismatch);

    if (SETTLED_TRANSACTION_STATUSES.has(transaction.status)) {
      this.loggerService.info({
        event: "PAYMENT_INTENT_REPLAY_SHORT_CIRCUIT",
        transactionId: transaction.id,
        status: transaction.status
      });

      return {
        success: true,
        paymentIntentId: transaction.stripePaymentIntentId ?? undefined,
        transactionId: transaction.id,
        transactionStatus: transaction.status
      };
    }

    if (transaction.stripePaymentIntentId) {
      return await this.#resumeFromRecordedPaymentIntent(transaction, transaction.stripePaymentIntentId);
    }

    return await this.#chargePaymentIntent(transaction, params);
  }

  /**
   * A row that already records a PaymentIntent must never create a second one: the live intent is
   * retrieved and its current status drives the outcome. This keeps a replayed delivery from
   * downgrading row state with a stale response, re-opening 3DS on a dead intent, or creating an
   * extra charge after Stripe prunes the key (replays are only guaranteed for 24 hours).
   */
  async #resumeFromRecordedPaymentIntent(transaction: StripeTransactionOutput, stripePaymentIntentId: string): Promise<PaymentIntentResult> {
    const paymentIntent = await this.stripe.paymentIntents.retrieve(stripePaymentIntentId);

    switch (paymentIntent.status) {
      case "succeeded":
      case "requires_capture":
      case "processing": {
        const update: Partial<Pick<StripeTransactionInput, "status">> = {};

        if (!this.#DEFERRED_STATUSES.has(paymentIntent.status)) {
          update.status = this.mapPaymentIntentStatusToTransactionStatus(paymentIntent.status);
        }

        if (update.status) {
          const updated = await this.stripeTransactionRepository.updateByIdUnlessSettled(transaction.id, update);

          if (!updated) {
            const settled = await this.#resultFromSettledWinner(transaction.id, paymentIntent.id);
            if (settled) return settled;
          }
        }

        return {
          success: true,
          paymentIntentId: paymentIntent.id,
          transactionId: transaction.id,
          transactionStatus: update.status ?? transaction.status
        };
      }

      case "requires_action":
      case "requires_confirmation":
        await this.#scheduleAbandonedAuthenticationCancel(transaction.id);
        return {
          success: false,
          paymentIntentId: paymentIntent.id,
          requiresAction: true,
          clientSecret: paymentIntent.client_secret || undefined,
          transactionId: transaction.id,
          transactionStatus: transaction.status
        };

      default: {
        const message = paymentIntent.last_payment_error?.message ?? transaction.errorMessage ?? CARD_DECLINED_MESSAGE;

        const updated = await this.stripeTransactionRepository.updateByIdUnlessSettled(transaction.id, {
          status: this.mapPaymentIntentStatusToTransactionStatus(paymentIntent.status),
          errorMessage: message
        });

        if (!updated) {
          const settled = await this.#resultFromSettledWinner(transaction.id, paymentIntent.id);
          if (settled) return settled;
        }

        throw createError(402, message, {
          errorCode: CARD_DECLINED_ERROR_CODE,
          errorType: "payment_error",
          ...declineCodeOf(paymentIntent)
        });
      }
    }
  }

  /**
   * A reused key must request the amount recorded on its row so a replay can never report success
   * for a different amount than was charged. Callers pass their policy: user-initiated top-ups
   * reject a changed amount as a definitive mismatch (the client rotates its key whenever the
   * amount changes, so a changed amount means a stale or misbehaving client); the wallet-reload job
   * tolerates it (it recomputes a live amount on every redelivery of the same job id) and the flow
   * proceeds with the recorded amount.
   */
  #ensureReusedKeyAmountConsistency(transaction: StripeTransactionOutput, requestedAmountInCents: number, onAmountMismatch: OnAmountMismatch): void {
    if (transaction.amount === requestedAmountInCents) {
      return;
    }

    this.loggerService.warn({
      event: "PAYMENT_INTENT_KEY_AMOUNT_MISMATCH",
      transactionId: transaction.id,
      recordedAmount: transaction.amount,
      requestedAmount: requestedAmountInCents,
      onAmountMismatch
    });

    if (onAmountMismatch === "reject") {
      throw new Error(IDEMPOTENCY_KEY_MISMATCH_ERROR_MESSAGE);
    }
  }

  /**
   * When updateByIdUnlessSettled() suppresses a write, a webhook settled the row mid-request and its
   * outcome is authoritative. Responding from the request's now-stale view would report a credited
   * payment as still pending (or as a failure), so the settled row drives the response instead.
   */
  async #resultFromSettledWinner(transactionId: string, fallbackPaymentIntentId?: string): Promise<PaymentIntentResult | undefined> {
    const winner = await this.stripeTransactionRepository.findById(transactionId);

    if (!winner || !SETTLED_TRANSACTION_STATUSES.has(winner.status)) {
      return undefined;
    }

    this.loggerService.info({
      event: "PAYMENT_INTENT_SETTLED_MID_REQUEST",
      transactionId,
      status: winner.status
    });

    return {
      success: true,
      paymentIntentId: winner.stripePaymentIntentId ?? fallbackPaymentIntentId,
      transactionId: winner.id,
      transactionStatus: winner.status
    };
  }

  async #chargePaymentIntent(
    transaction: StripeTransactionOutput,
    params: { customer: string; payment_method: string; confirm: boolean; offSession?: boolean; metadata?: Record<string, string>; idempotencyKey?: string }
  ): Promise<PaymentIntentResult> {
    const createOptions: Parameters<Stripe["paymentIntents"]["create"]> = [
      {
        customer: params.customer,
        payment_method: params.payment_method,
        amount: transaction.amount,
        currency: STRIPE_CURRENCY,
        confirm: params.confirm,
        ...(params.offSession && OFF_SESSION_CHARGE_OPTIONS),
        metadata: {
          ...params.metadata,
          internal_transaction_id: transaction.id
        },
        payment_method_types: ["card", "link"]
      }
    ];

    if (params.idempotencyKey) {
      createOptions.push({ idempotencyKey: params.idempotencyKey });
    }

    try {
      const paymentIntent = await this.stripe.paymentIntents.create(...createOptions);
      const update: Partial<Pick<StripeTransactionInput, "stripePaymentIntentId" | "status">> = { stripePaymentIntentId: paymentIntent.id };

      if (!this.#DEFERRED_STATUSES.has(paymentIntent.status)) {
        update.status = this.mapPaymentIntentStatusToTransactionStatus(paymentIntent.status);
      }

      const updated = await this.stripeTransactionRepository.updateByIdUnlessSettled(transaction.id, update);

      if (!updated) {
        const settled = await this.#resultFromSettledWinner(transaction.id, paymentIntent.id);
        if (settled) return settled;
      }

      const transactionStatus = update.status ?? transaction.status;

      switch (paymentIntent.status) {
        case "succeeded":
        case "requires_capture":
          return { success: true, paymentIntentId: paymentIntent.id, transactionId: transaction.id, transactionStatus };

        case "requires_action":
          await this.#scheduleAbandonedAuthenticationCancel(transaction.id);
          return {
            success: false,
            paymentIntentId: paymentIntent.id,
            requiresAction: true,
            clientSecret: paymentIntent.client_secret || undefined,
            transactionId: transaction.id,
            transactionStatus
          };

        case "requires_payment_method":
          throw createError(402, CARD_DECLINED_MESSAGE, {
            errorCode: CARD_DECLINED_ERROR_CODE,
            errorType: "payment_error",
            ...declineCodeOf(paymentIntent)
          });

        default:
          throw new Error(`Payment failed with status: ${paymentIntent.status}`);
      }
    } catch (error) {
      if (error instanceof Stripe.errors.StripeError && error.code === "idempotency_key_in_use") {
        this.loggerService.warn({ event: "PAYMENT_INTENT_KEY_IN_USE", transactionId: transaction.id });
        throw new Error(PAYMENT_IN_PROGRESS_ERROR_MESSAGE, { cause: error });
      }

      if (error instanceof Stripe.errors.StripeIdempotencyError) {
        throw error;
      }

      let paymentIntentId: string | undefined;
      if (error instanceof Stripe.errors.StripeError && error.raw) {
        const rawError = error.raw as { payment_intent?: Stripe.PaymentIntent };
        paymentIntentId = rawError.payment_intent?.id;
      }

      const updated = await this.stripeTransactionRepository.updateByIdUnlessSettled(transaction.id, {
        status: "failed",
        errorMessage: customerFacingFailureReason(error),
        stripePaymentIntentId: paymentIntentId
      });

      if (!updated) {
        const settled = await this.#resultFromSettledWinner(transaction.id, paymentIntentId);
        if (settled) return settled;
      }

      throw error;
    }
  }

  /** Best-effort: a refused cancel is logged so the authentication decline the caller is recording still lands. */
  async cancelUnauthenticatedPaymentIntent(paymentIntentId: string): Promise<void> {
    try {
      await this.#cancelAbandonedPaymentIntent(paymentIntentId);
    } catch (error) {
      this.loggerService.error({ event: "PAYMENT_INTENT_CANCEL_FAILED", paymentIntentId, error });
    }
  }

  /** Closes out a top-up whose customer never finished 3DS, so it stops reading as awaiting authentication in their history. */
  async cancelAbandonedAuthentication(transactionId: string): Promise<void> {
    const transaction = await this.stripeTransactionRepository.findById(transactionId);

    if (!transaction?.stripePaymentIntentId || StripeTransactionService.TERMINAL_TRANSACTION_STATUSES.has(transaction.status)) {
      return;
    }

    const paymentIntent = await this.stripe.paymentIntents.retrieve(transaction.stripePaymentIntentId);

    if (paymentIntent.status === "canceled") {
      await this.stripeTransactionRepository.updateByPaymentIntentIdUnlessSettled(paymentIntent.id, { status: "canceled" });
      return;
    }

    if (!UNFINISHED_AUTHENTICATION_STATUSES.has(paymentIntent.status)) {
      return;
    }

    await this.#cancelAbandonedPaymentIntent(paymentIntent.id);
    this.loggerService.info({ event: "ABANDONED_AUTHENTICATION_CANCELED", transactionId, paymentIntentId: paymentIntent.id });
  }

  async #cancelAbandonedPaymentIntent(paymentIntentId: string): Promise<void> {
    await this.stripe.paymentIntents.cancel(paymentIntentId, { cancellation_reason: "abandoned" });
    await this.stripeTransactionRepository.updateByPaymentIntentIdUnlessSettled(paymentIntentId, { status: "canceled" });
  }

  /** Best-effort: losing the cleanup only leaves the row awaiting authentication, which must never fail the charge the customer is about to authenticate. */
  async #scheduleAbandonedAuthenticationCancel(transactionId: string): Promise<void> {
    try {
      await this.jobQueueService.enqueue(new CancelAbandonedAuthentication({ transactionId }), cancelAbandonedAuthenticationOptionsFor(transactionId));
    } catch (error) {
      this.loggerService.error({ event: "ABANDONED_AUTHENTICATION_CANCEL_NOT_SCHEDULED", transactionId, error });
    }
  }

  private mapPaymentIntentStatusToTransactionStatus(
    status: Stripe.PaymentIntent.Status
  ): "created" | "pending" | "requires_action" | "succeeded" | "failed" | "refunded" | "canceled" {
    switch (status) {
      case "succeeded":
        return "succeeded";
      case "requires_capture":
        return "succeeded";
      case "requires_action":
      case "requires_confirmation":
        return "requires_action";
      case "requires_payment_method":
        return "failed";
      case "canceled":
        return "canceled";
      case "processing":
        return "pending";
      default:
        return "pending";
    }
  }

  private readonly resolveTransactionExecutor = wrap(
    timeout(60_000, TimeoutStrategy.Aggressive),
    retry(
      handleWhenResult(result => !StripeTransactionService.TERMINAL_TRANSACTION_STATUSES.has((result as StripeTransactionOutput).status)),
      {
        maxAttempts: Infinity,
        backoff: new ConstantBackoff(500)
      }
    )
  );

  async resolveTransaction(transactionId: string): Promise<StripeTransactionOutput> {
    await this.timerService.delay(4_000);

    let lastTransaction: StripeTransactionOutput | undefined;

    try {
      lastTransaction = await this.resolveTransactionExecutor.execute(async () => {
        const transaction = await this.stripeTransactionRepository.findById(transactionId);

        assert(transaction, 404, "Transaction not found");

        lastTransaction = transaction;

        return transaction;
      });
    } catch (error) {
      if (!(error instanceof TaskCancelledError)) {
        throw error;
      }
    }

    assert(lastTransaction, 404, "Transaction not found");

    return lastTransaction;
  }

  /** Locks its row only against other writers, since the payment's credit is recorded on another connection whose foreign key reads the row. */
  @WithTransaction()
  async settleSucceededTransaction(params: {
    transactionId: string;
    chargeId: string | undefined;
    paymentMethodType: string | undefined;
    cardBrand: string | undefined;
    cardLast4: string | undefined;
    receiptUrl: string | undefined;
    stripePaymentIntentId: string | undefined;
    paymentAmount: number;
    /** The user whose own Stripe customer paid; a team's customer belongs to no one, so its buyer is the member the locked row names. */
    customerUserId: string | undefined;
    team?: OrganizationOutput;
    eventDescription: string;
    endTrial?: boolean;
    isAutoRecharge: boolean;
  }): Promise<{
    settled: boolean;
    bonusAmount: number;
    bonusWindowOpened?: FirstPurchaseBonusWindowOpened["data"];
    toppedUpWallet?: ToppedUpWallet;
    actingUserId: string | null;
  }> {
    const transaction = await this.stripeTransactionRepository.findOneByAndLock({ id: params.transactionId }, { strength: "no key update" });

    if (!transaction) {
      this.loggerService.warn({
        event: "TRANSACTION_NOT_FOUND_FOR_UPDATE",
        transactionId: params.transactionId,
        description: params.eventDescription
      });
      return { settled: false, bonusAmount: 0, actingUserId: null };
    }

    if (SETTLED_TRANSACTION_STATUSES.has(transaction.status)) {
      this.loggerService.info({
        event: "PAYMENT_ALREADY_PROCESSED",
        transactionId: params.transactionId,
        status: transaction.status,
        description: params.eventDescription
      });
      return { settled: false, bonusAmount: 0, actingUserId: null };
    }

    const actingUserId = params.customerUserId ?? transaction.userId;

    const eligibleBonus = await this.firstPurchaseBonusService.getEligibleBonusAmount(transaction, params.paymentAmount);

    await this.stripeTransactionRepository.updateById(params.transactionId, {
      status: "succeeded",
      stripeChargeId: params.chargeId,
      paymentMethodType: params.paymentMethodType,
      cardBrand: params.cardBrand,
      cardLast4: params.cardLast4,
      receiptUrl: params.receiptUrl,
      stripePaymentIntentId: params.stripePaymentIntentId
    });
    await this.#queueAffiliateCommissionSync(transaction, "settlement");

    const bonusAmount = await this.firstPurchaseBonusService.recordGrant(transaction, eligibleBonus.bonusCents);
    const bonusWindowOpened = bonusAmount === 0 ? await this.firstPurchaseBonusService.findWindowOpenedBy(transaction) : undefined;

    // Single combined top-up: two calls would double chain fees and race on retrieveDeploymentLimit.
    const toppedUpWallet = await this.refillService.topUpWallet(params.paymentAmount + bonusAmount, payerOf(transaction, actingUserId, params.team), {
      endTrial: params.endTrial,
      payment: {
        currency: transaction.currency,
        cardBrand: params.cardBrand,
        paymentMethodType: params.paymentMethodType,
        transactionId: transaction.id,
        source: transaction.type,
        isAutoRecharge: params.isAutoRecharge,
        ...(bonusAmount > 0 ? { bonusAmountCents: bonusAmount } : {})
      }
    });

    if (transaction.type === "payment_intent") {
      await this.domainEventsService.publish(new IssueCardPaymentInvoiceCommand({ transactionId: transaction.id }));
    }

    if (bonusAmount > 0 && actingUserId) {
      this.firstPurchaseBonusService.trackBonusGranted(actingUserId, params.paymentAmount, bonusAmount, eligibleBonus.window);
      this.loggerService.info({
        event: "FIRST_PURCHASE_BONUS_GRANTED",
        transactionId: params.transactionId,
        userId: actingUserId,
        paidAmountCents: params.paymentAmount,
        bonusAmountCents: bonusAmount,
        window: eligibleBonus.window
      });
    }

    return { settled: true, bonusAmount, bonusWindowOpened, toppedUpWallet, actingUserId };
  }

  /** Runs before the payer's wallet changes: a failed enqueue after the chain call would roll the write back and let the webhook retry move the payer's balance twice. */
  async #queueAffiliateCommissionSync(transaction: StripeTransactionOutput, trigger: AffiliateCommissionSyncTrigger): Promise<void> {
    if (transaction.type !== "payment_intent") return;

    await this.jobQueueService.enqueue(new SyncAffiliateCommission({ transactionId: transaction.id, trigger }));
  }

  /** A payment row goes with its payer's account, while a commission earned on it stays and still has to follow what happens to the charge. */
  async #queueCommissionReversalOfDeletedPayment(stripeChargeId: string, reversal: DeletedPaymentReversal): Promise<void> {
    await this.jobQueueService.enqueue(new ReverseDeletedPaymentCommission({ stripeChargeId, reversal }));
  }

  async settlePaymentIntent(event: Stripe.PaymentIntentSucceededEvent): Promise<SettlementOutcome> {
    const paymentIntent = event.data.object;
    const customerId = paymentIntent.customer as string;

    if (paymentIntent.metadata.type === "payment_method_validation") {
      this.loggerService.info({
        event: "SKIP_PAYMENT_METHOD_VALIDATION_PROCESSING",
        paymentIntentId: paymentIntent.id
      });
      return {};
    }

    const transaction = paymentIntent.metadata.internal_transaction_id
      ? await this.stripeTransactionRepository.findById(paymentIntent.metadata.internal_transaction_id)
      : await this.stripeTransactionRepository.findByPaymentIntentId(paymentIntent.id);

    if (!transaction && !isCreatedByConsole(paymentIntent)) {
      this.loggerService.info({
        event: "PAYMENT_INTENT_OF_ANOTHER_PRODUCT_IGNORED",
        paymentIntentId: paymentIntent.id
      });
      return {};
    }

    assert(transaction, 500, "Failed to find existing transaction for payment intent", {
      paymentIntentId: paymentIntent.id,
      stripeTransactionId: paymentIntent.metadata.internal_transaction_id
    });

    const chargeId = paymentIntent.latest_charge
      ? typeof paymentIntent.latest_charge === "string"
        ? paymentIntent.latest_charge
        : paymentIntent.latest_charge.id
      : undefined;

    return this.#settleFromWebhook({
      customerId,
      transaction,
      chargeId,
      paymentMethodType: paymentIntent.payment_method_types?.[0],
      paymentAmount: paymentIntent.amount_received ?? paymentIntent.amount,
      stripePaymentIntentId: paymentIntent.id,
      eventDescription: `payment_intent ${paymentIntent.id}`,
      isAutoRecharge: paymentIntent.metadata[AUTO_RECHARGE_METADATA_KEY] === "true"
    });
  }

  async settleInvoice(event: Stripe.InvoicePaidEvent | Stripe.InvoicePaymentSucceededEvent): Promise<SettlementOutcome> {
    const invoice = event.data.object;
    const customerId = typeof invoice.customer === "string" ? invoice.customer : invoice.customer?.id ?? null;

    const transaction = await this.stripeTransactionRepository.findByInvoiceId(invoice.id);
    if (!transaction) {
      // Double-credit guard: ordinary charged invoices have no pre-created row (only the coupon-claim
      // and admin manual-credit paths pre-create one), so they no-op here.
      this.loggerService.info({
        event: "INVOICE_NO_MATCHING_TRANSACTION",
        invoiceId: invoice.id
      });
      return {};
    }

    if (transaction.type === "payment_intent") {
      this.loggerService.info({
        event: "INVOICE_OF_SETTLED_CARD_PAYMENT",
        invoiceId: invoice.id,
        transactionId: transaction.id
      });
      return {};
    }

    const payment = invoice.payments?.data[0]?.payment;
    const chargeId = payment?.charge ? (typeof payment.charge === "string" ? payment.charge : payment.charge.id) : undefined;
    const stripePaymentIntentId = payment?.payment_intent
      ? typeof payment.payment_intent === "string"
        ? payment.payment_intent
        : payment.payment_intent.id
      : undefined;
    // A granted manual credit must not graduate a trial user; every other invoice (coupon claims,
    // card purchases) leaves endTrial undefined so RefillService's default ends the trial.
    const endTrial = TRIAL_PRESERVING_TRANSACTION_TYPES.has(transaction.type) ? false : undefined;

    return this.#settleFromWebhook({
      customerId,
      transaction,
      chargeId,
      paymentMethodType: undefined,
      paymentAmount: transaction.amount,
      stripePaymentIntentId,
      eventDescription: `invoice ${invoice.id}`,
      endTrial,
      isAutoRecharge: false
    });
  }

  /**
   * Credits the wallet for a settled Stripe charge: resolves the owning user, enriches the row with the
   * charge's card details, and records the succeeded transaction. Once that transaction has committed it
   * publishes the draining-deployment funding command, then returns the events the caller should publish
   * (first-purchase bonus, its window opening, automatic recharge success, credits added). Everything runs post-commit so a
   * rolled-back credit can neither fund deployments nor send an email. The auto-recharge and credits-added
   * events are returned only when this delivery actually credited the wallet, so retries and replays never
   * notify twice.
   */
  async #settleFromWebhook(params: {
    customerId: string | null;
    transaction: StripeTransactionOutput;
    chargeId: string | undefined;
    paymentMethodType: string | undefined;
    paymentAmount: number;
    stripePaymentIntentId: string | undefined;
    eventDescription: string;
    endTrial?: boolean;
    isAutoRecharge: boolean;
  }): Promise<SettlementOutcome> {
    if (!params.customerId) {
      this.loggerService.error({
        event: "PAYMENT_MISSING_CUSTOMER_ID",
        description: params.eventDescription
      });
      return {};
    }

    const customerOwner = await this.payerService.findByStripeCustomerId(params.customerId);
    if (!customerOwner) {
      this.loggerService.error({
        event: "USER_NOT_FOUND",
        customerId: params.customerId,
        description: params.eventDescription
      });
      return {};
    }

    const payingTeam = await this.#payingTeamOf(customerOwner, params.transaction);
    if (!payingTeam) {
      return {};
    }

    if (payingTeam.team?.deletedAt && params.transaction.type === "payment_intent" && params.stripePaymentIntentId) {
      await this.refundPaymentOfDeletedTeam({
        transactionId: params.transaction.id,
        paymentIntentId: params.stripePaymentIntentId,
        paymentAmount: params.paymentAmount
      });
      return {};
    }

    let cardBrand: string | undefined;
    let cardLast4: string | undefined;
    let receiptUrl: string | undefined;

    if (params.chargeId) {
      try {
        const charge = await this.stripe.charges.retrieve(params.chargeId);
        cardBrand = charge.payment_method_details?.card?.brand ?? undefined;
        cardLast4 = charge.payment_method_details?.card?.last4 ?? undefined;
        receiptUrl = charge.receipt_url ?? undefined;
      } catch (error) {
        this.loggerService.warn({
          event: "CHARGE_DETAILS_FETCH_FAILED",
          chargeId: params.chargeId,
          error
        });
      }
    }

    const {
      settled,
      bonusAmount,
      bonusWindowOpened,
      toppedUpWallet,
      actingUserId: userId
    } = await this.settleSucceededTransaction({
      transactionId: params.transaction.id,
      chargeId: params.chargeId,
      paymentMethodType: params.paymentMethodType,
      cardBrand,
      cardLast4,
      receiptUrl,
      stripePaymentIntentId: params.stripePaymentIntentId,
      paymentAmount: params.paymentAmount,
      customerUserId: "user" in customerOwner ? customerOwner.user.id : undefined,
      team: payingTeam.team,
      eventDescription: params.eventDescription,
      endTrial: params.endTrial,
      isAutoRecharge: params.isAutoRecharge
    });

    if (toppedUpWallet) {
      await this.domainEventsService.publish(new FundDrainingDeploymentsCommand(toppedUpWallet), {
        singletonKey: `${FundDrainingDeploymentsCommand.name}.${toppedUpWallet.walletId}`
      });
    }

    return {
      bonusGrant: bonusAmount > 0 && userId ? { userId, bonusAmountCents: bonusAmount, paidAmountCents: params.paymentAmount } : undefined,
      bonusWindowOpened,
      autoRecharge:
        settled && params.isAutoRecharge
          ? { userId, transactionId: params.transaction.id, amountCents: params.paymentAmount, walletId: toppedUpWallet?.walletId }
          : undefined,
      creditsAdded: settled
        ? {
            userId,
            transactionId: params.transaction.id,
            source: params.transaction.type,
            isAutoRecharge: params.isAutoRecharge,
            paidAmountCents: params.paymentAmount,
            bonusAmountCents: bonusAmount,
            stripeCustomerId: params.customerId,
            stripePaymentIntentId: params.stripePaymentIntentId,
            stripeInvoiceId: params.transaction.stripeInvoiceId ?? undefined
          }
        : undefined
    };
  }

  /** Never refunds a payment whose credit landed or may still land, and leaves its charge unrecorded so no later refund of that charge debits the team. */
  @WithTransaction()
  async refundPaymentOfDeletedTeam(params: { transactionId: string; paymentIntentId: string; paymentAmount: number }): Promise<void> {
    const transaction = await this.stripeTransactionRepository.findOneByAndLock({ id: params.transactionId }, { strength: "no key update" });

    if (!transaction || SETTLED_TRANSACTION_STATUSES.has(transaction.status)) {
      this.loggerService.info({ event: "PAYMENT_ALREADY_PROCESSED", transactionId: params.transactionId, status: transaction?.status });
      return;
    }

    if (await this.paymentCreditService.hasLanded(transaction.id)) {
      this.loggerService.warn({ event: "DELETED_TEAM_PAYMENT_ALREADY_CREDITED", transactionId: transaction.id, organizationId: transaction.organizationId });
      throw createError(409, "The team organization was deleted after this payment was credited", { errorCode: ORGANIZATION_DELETED_ERROR_CODE });
    }

    const refund = await this.#refundOnce(transaction.id, params.paymentIntentId);

    if (refund) {
      await this.#recordRefund(transaction, params.paymentIntentId, refund);
    } else {
      await this.#recordEarlierRefund(transaction, params);
    }
  }

  /** Returns nothing when Stripe says the payment is already refunded, by hand or by an earlier attempt whose idempotency key has expired. */
  async #refundOnce(transactionId: string, paymentIntentId: string): Promise<Stripe.Refund | undefined> {
    try {
      return await this.stripe.refunds.create(
        { payment_intent: paymentIntentId, metadata: { internal_transaction_id: transactionId } },
        { idempotencyKey: `deleted-team-payment-refund:${paymentIntentId}` }
      );
    } catch (error) {
      if (error instanceof Stripe.errors.StripeError && error.code === CHARGE_ALREADY_REFUNDED_STRIPE_CODE) return undefined;

      throw error;
    }
  }

  /** A pending refund settles the row too, since no event this endpoint handles would report its later failure. */
  async #recordRefund(transaction: StripeTransactionOutput, paymentIntentId: string, refund: Stripe.Refund): Promise<void> {
    const refundLog = {
      transactionId: transaction.id,
      organizationId: transaction.organizationId,
      paymentIntentId,
      refundId: refund.id,
      refundStatus: refund.status,
      amountRefunded: refund.amount
    };

    if (refund.status === "failed" || refund.status === "canceled") {
      this.loggerService.error({ event: "DELETED_TEAM_PAYMENT_REFUND_FAILED", ...refundLog, failureReason: refund.failure_reason });
      throw createError(502, "Stripe did not refund the payment of the deleted team", { errorCode: REFUND_FAILED_ERROR_CODE });
    }

    await this.stripeTransactionRepository.updateById(transaction.id, {
      status: "refunded",
      amountRefunded: refund.amount,
      stripePaymentIntentId: paymentIntentId
    });

    if (refund.status === "succeeded") {
      this.loggerService.info({ event: "DELETED_TEAM_PAYMENT_REFUNDED", ...refundLog });
    } else {
      this.loggerService.warn({ event: "DELETED_TEAM_PAYMENT_REFUND_PENDING", ...refundLog });
    }
  }

  /** Only refunds Stripe reports succeeded count, so a payment refunded in part or still pending keeps failing until a person or a later delivery settles it. */
  async #recordEarlierRefund(transaction: StripeTransactionOutput, { paymentIntentId, paymentAmount }: { paymentIntentId: string; paymentAmount: number }) {
    const { data: refunds } = await this.stripe.refunds.list({ payment_intent: paymentIntentId, limit: 100 });
    const amountRefunded = refunds.filter(refund => refund.status === "succeeded").reduce((sum, refund) => sum + refund.amount, 0);
    const refundLog = { transactionId: transaction.id, organizationId: transaction.organizationId, paymentIntentId, amountRefunded, paymentAmount };

    if (amountRefunded < paymentAmount) {
      this.loggerService.error({ event: "DELETED_TEAM_PAYMENT_PARTLY_REFUNDED", ...refundLog });
      throw createError(409, "The payment of the deleted team is refunded only in part", { errorCode: PAYMENT_PARTLY_REFUNDED_ERROR_CODE });
    }

    await this.stripeTransactionRepository.updateById(transaction.id, { status: "refunded", amountRefunded, stripePaymentIntentId: paymentIntentId });
    this.loggerService.info({ event: "DELETED_TEAM_PAYMENT_ALREADY_REFUNDED", ...refundLog });
  }

  @WithTransaction()
  async failPaymentIntent(event: Stripe.PaymentIntentPaymentFailedEvent): Promise<void> {
    const paymentIntent = event.data.object;
    const paymentError = paymentIntent.last_payment_error;
    const errorMessage = paymentError?.message ?? PAYMENT_FAILED_MESSAGE;

    await this.stripeTransactionRepository.updateByPaymentIntentIdUnlessSettled(paymentIntent.id, {
      status: "failed",
      errorMessage
    });

    const topUp = await this.#findTopUpTransaction(paymentIntent);

    this.loggerService.warn({
      event: "PAYMENT_INTENT_FAILED",
      paymentIntentId: paymentIntent.id,
      transactionId: topUp?.id,
      userId: topUp?.userId,
      errorMessage,
      errorCode: paymentError?.code,
      declineCode: paymentError?.decline_code
    });

    if (topUp) {
      await this.#trackTopUpFailed(event, topUp);
    }
  }

  /** Found through the intent's metadata, since a synchronous decline can reach this webhook before the charge request records the intent id. */
  async #findTopUpTransaction(paymentIntent: Stripe.PaymentIntent): Promise<StripeTransactionOutput | undefined> {
    const transactionId = paymentIntent.metadata.internal_transaction_id;
    return transactionId ? await this.stripeTransactionRepository.findById(transactionId) : undefined;
  }

  async #trackTopUpFailed(event: Stripe.PaymentIntentPaymentFailedEvent, transaction: StripeTransactionOutput): Promise<void> {
    if (!transaction.userId) return;

    const paymentIntent = event.data.object;
    const paymentError = paymentIntent.last_payment_error;
    const organization = transaction.organizationId ? await this.organizationRepository.findById(transaction.organizationId) : undefined;

    this.analyticsService.track(
      transaction.userId,
      "balance_top_up_failed",
      {
        amount_cents: paymentIntent.amount,
        amount_usd: paymentIntent.amount / 100,
        currency: paymentIntent.currency,
        error_code: paymentError?.code,
        decline_code: paymentError?.decline_code,
        payment_method_type: paymentError?.payment_method?.type,
        card_brand: paymentError?.payment_method?.card?.brand,
        transaction_id: transaction.id,
        auto_recharge: paymentIntent.metadata[AUTO_RECHARGE_METADATA_KEY] === "true",
        ...organizationAnalyticsProperties(organization)
      },
      { insertId: event.id }
    );
  }

  @WithTransaction()
  async cancelPaymentIntent(event: Stripe.PaymentIntentCanceledEvent): Promise<void> {
    const paymentIntent = event.data.object;

    await this.stripeTransactionRepository.updateByPaymentIntentIdUnlessSettled(paymentIntent.id, {
      status: "canceled"
    });

    this.loggerService.info({
      event: "PAYMENT_INTENT_CANCELED",
      paymentIntentId: paymentIntent.id
    });
  }

  async refundCharge(event: Stripe.ChargeRefundedEvent): Promise<void> {
    const charge = event.data.object;
    const customerId = charge.customer as string;

    if (!customerId) {
      this.loggerService.error({ event: "CHARGE_REFUNDED_MISSING_CUSTOMER_ID", chargeId: charge.id });
      return;
    }

    const customerOwner = await this.payerService.findByStripeCustomerId(customerId);
    if (!customerOwner) {
      this.loggerService.error({ event: "CHARGE_REFUNDED_USER_NOT_FOUND", customerId, chargeId: charge.id });
      await this.#queueCommissionReversalOfDeletedPayment(charge.id, { reason: "refund", amount: charge.amount, amountRefunded: charge.amount_refunded });
      return;
    }

    await this.applyRefund({
      chargeId: charge.id,
      paymentIntentId: typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id,
      amountRefunded: charge.amount_refunded,
      fullyRefunded: charge.refunded,
      customerOwner
    });
  }

  /** Money moves only when the Stripe customer and the transaction row name the same payer: one team, or no team at all. */
  async #payingTeamOf(customerOwner: StripeCustomerOwner, transaction: StripeTransactionOutput): Promise<{ team?: OrganizationOutput } | undefined> {
    const rowOrganization = transaction.organizationId ? await this.organizationRepository.findById(transaction.organizationId) : undefined;
    const rowTeam = rowOrganization?.type === "team" ? rowOrganization : undefined;
    const customerTeamId = "team" in customerOwner ? customerOwner.team.id : undefined;

    if (rowTeam?.id !== customerTeamId) {
      this.loggerService.error({
        event: "PAYMENT_PAYER_MISMATCH",
        transactionId: transaction.id,
        organizationId: transaction.organizationId,
        customerOrganizationId: customerTeamId
      });
      return undefined;
    }

    return { team: rowTeam };
  }

  /** Debits the wallet of the organization the transaction row names as payer, whoever refunds and wherever its buyer is now. */
  @WithTransaction()
  async applyRefund(params: {
    chargeId: string;
    paymentIntentId?: string;
    amountRefunded: number;
    fullyRefunded: boolean;
    customerOwner: StripeCustomerOwner;
  }): Promise<void> {
    // Locked read: concurrent charge.refunded deliveries serialize here, so the loser
    // re-reads the committed amountRefunded/status and bails on the idempotency check
    // instead of double-debiting the wallet.
    const transaction = await this.stripeTransactionRepository.findOneByAndLock({ stripeChargeId: params.chargeId }, { strength: "no key update" });

    if (!transaction) {
      await this.#assertRefundedPaymentNotAwaitingCredit(params);
      this.loggerService.warn({ event: "CHARGE_REFUNDED_NO_TRANSACTION", chargeId: params.chargeId });
      return;
    }

    // Idempotency check: if we've already processed up to this refund amount, skip
    if (transaction.amountRefunded >= params.amountRefunded) {
      this.loggerService.info({
        event: "CHARGE_REFUND_ALREADY_PROCESSED",
        chargeId: params.chargeId,
        transactionId: transaction.id,
        storedAmountRefunded: transaction.amountRefunded,
        incomingAmountRefunded: params.amountRefunded
      });
      return;
    }

    // Calculate delta based on what we've already processed, not previous_attributes
    // This handles both retries and partial refunds correctly
    const refundedAmount = params.amountRefunded - transaction.amountRefunded;
    if (refundedAmount <= 0) {
      this.loggerService.warn({ event: "CHARGE_REFUNDED_NO_DELTA", chargeId: params.chargeId, totalRefunded: params.amountRefunded });
      return;
    }

    // Only reduce wallet balance if the transaction was successful (user actually received credits)
    if (transaction.status !== "succeeded" && transaction.status !== "refunded") {
      this.loggerService.info({
        event: "CHARGE_REFUNDED_SKIPPED",
        chargeId: params.chargeId,
        transactionId: transaction.id,
        transactionStatus: transaction.status,
        reason: "Transaction was not in succeeded state, user never received credits"
      });
      return;
    }

    const payingTeam = await this.#payingTeamOf(params.customerOwner, transaction);
    if (!payingTeam) {
      return;
    }

    const isFullyRefunded = params.fullyRefunded;

    // Claw back the first-purchase bonus only on the first transition to fully-refunded
    // (pre-update status check); partial refunds never touch the bonus. bonusAmount stays
    // on the row as the audit record of the grant.
    const bonusClawback = isFullyRefunded && transaction.status !== "refunded" && transaction.bonusAmount > 0 ? transaction.bonusAmount : 0;

    await this.stripeTransactionRepository.updateById(transaction.id, {
      amountRefunded: params.amountRefunded,
      ...(isFullyRefunded ? { status: "refunded" } : {})
    });
    await this.#queueAffiliateCommissionSync(transaction, "refund");

    const payer = payerOf(transaction, "user" in params.customerOwner ? params.customerOwner.user.id : undefined, payingTeam.team);

    await this.refillService.reduceWalletBalance(refundedAmount + bonusClawback, payer, {
      currency: transaction.currency,
      transactionId: transaction.id,
      refundedBefore: transaction.amountRefunded,
      refundedAfter: params.amountRefunded
    });

    if (bonusClawback > 0) {
      this.loggerService.info({
        event: "FIRST_PURCHASE_BONUS_CLAWED_BACK",
        chargeId: params.chargeId,
        userId: payer.userId,
        transactionId: transaction.id,
        bonusAmountCents: bonusClawback
      });
    }

    this.loggerService.info({
      event: "CHARGE_REFUNDED",
      chargeId: params.chargeId,
      userId: payer.userId,
      organizationId: payer.organizationId,
      refundedAmount,
      totalRefunded: params.amountRefunded,
      previouslyRefunded: transaction.amountRefunded,
      isFullyRefunded,
      transactionId: transaction.id
    });
  }

  /** Only a credited payment records its charge, so a refund that finds its payment uncredited, or credited under this charge since the read above, is refused for Stripe to deliver again. */
  async #assertRefundedPaymentNotAwaitingCredit({ chargeId, paymentIntentId }: { chargeId: string; paymentIntentId?: string }): Promise<void> {
    const payment = paymentIntentId && (await this.stripeTransactionRepository.findByPaymentIntentId(paymentIntentId));

    if (!payment || (SETTLED_TRANSACTION_STATUSES.has(payment.status) && payment.stripeChargeId !== chargeId)) return;

    this.loggerService.warn({ event: "CHARGE_REFUNDED_BEFORE_CREDIT", chargeId, transactionId: payment.id, transactionStatus: payment.status });
    throw createError(409, "The refunded payment is not credited yet, so its refund is applied once it is", { errorCode: REFUND_BEFORE_CREDIT_ERROR_CODE });
  }

  /** Leaves the payer's own balance as it is: the dispute is recorded only so the affiliate commission on this charge waits for its outcome. */
  @WithTransaction()
  async recordDisputeOpened(event: Stripe.ChargeDisputeCreatedEvent): Promise<void> {
    const dispute = event.data.object;
    const transaction = await this.#findDisputedTransactionAndLock(dispute);
    if (!transaction) return;

    if (dispute.status === PREVENTED_DISPUTE_STATUS) {
      this.loggerService.info({
        event: "CHARGE_DISPUTE_PREVENTED",
        chargeId: transaction.stripeChargeId,
        disputeId: dispute.id,
        transactionId: transaction.id,
        userId: transaction.userId
      });
      return;
    }

    const openedAt = new Date(event.created * 1000);
    if (transaction.disputeOpenedAt && transaction.disputeOpenedAt >= openedAt) return;

    await this.stripeTransactionRepository.updateById(transaction.id, { disputeOpenedAt: openedAt });

    this.loggerService.info({
      event: "CHARGE_DISPUTE_OPENED",
      chargeId: transaction.stripeChargeId,
      disputeId: dispute.id,
      transactionId: transaction.id,
      userId: transaction.userId
    });
  }

  /** Leaves the payer's own balance as it is: the withdrawal is recorded only so the affiliate commission on this charge is taken back until the dispute is decided. */
  @WithTransaction()
  async recordDisputeFundsWithdrawn(event: Stripe.ChargeDisputeFundsWithdrawnEvent): Promise<void> {
    const dispute = event.data.object;
    const transaction = await this.#findDisputedTransactionAndLock(dispute);
    if (!transaction) return;

    const withdrawnAt = new Date(event.created * 1000);
    if (transaction.disputeFundsWithdrawnAt && transaction.disputeFundsWithdrawnAt >= withdrawnAt) return;

    await this.stripeTransactionRepository.updateById(transaction.id, { disputeFundsWithdrawnAt: withdrawnAt });
    await this.#queueAffiliateCommissionSync(transaction, "dispute");

    this.loggerService.info({
      event: "CHARGE_DISPUTE_FUNDS_WITHDRAWN",
      chargeId: transaction.stripeChargeId,
      disputeId: dispute.id,
      transactionId: transaction.id,
      userId: transaction.userId
    });
  }

  /** Leaves the payer's own balance as it is: the outcome is recorded only so the affiliate commission on this charge is released or taken back. */
  async recordDisputeClosed(event: Stripe.ChargeDisputeClosedEvent): Promise<void> {
    const dispute = event.data.object;
    const isLost = dispute.status === "lost";
    const hasAnotherUndecidedDispute = !isLost && (await this.#hasAnotherUndecidedDispute(dispute));

    await this.txService.transaction(async () => this.#recordDisputeClose(event, hasAnotherUndecidedDispute));
  }

  /** Takes the outcome of the charge's other disputes as already asked of Stripe, so the payment row lock is never held across a Stripe call. */
  async #recordDisputeClose(event: Stripe.ChargeDisputeClosedEvent, hasAnotherUndecidedDispute: boolean): Promise<void> {
    const dispute = event.data.object;
    const isLost = dispute.status === "lost";
    const transaction = await this.#findDisputedTransactionAndLock(dispute);
    if (!transaction) {
      if (isLost) await this.#queueCommissionReversalOfDeletedPayment(this.#chargeIdOf(dispute), { reason: "dispute_lost" });
      return;
    }

    const closedAt = new Date(event.created * 1000);
    const isAlreadyRecorded = isLost ? !!transaction.disputeLostAt : !!transaction.disputeClosedAt && transaction.disputeClosedAt >= closedAt;
    if (isAlreadyRecorded) return;

    if (hasAnotherUndecidedDispute) {
      this.loggerService.info({
        event: "CHARGE_DISPUTE_CLOSED_WITH_ANOTHER_OPEN",
        chargeId: transaction.stripeChargeId,
        disputeId: dispute.id,
        status: dispute.status,
        transactionId: transaction.id,
        userId: transaction.userId
      });
      return;
    }

    await this.stripeTransactionRepository.updateById(transaction.id, { disputeClosedAt: closedAt, ...(isLost && { disputeLostAt: closedAt }) });
    await this.#queueAffiliateCommissionSync(transaction, "dispute");

    this.loggerService.info({
      event: isLost ? "CHARGE_DISPUTE_LOST" : "CHARGE_DISPUTE_CLOSED",
      chargeId: transaction.stripeChargeId,
      disputeId: dispute.id,
      status: dispute.status,
      transactionId: transaction.id,
      userId: transaction.userId
    });
  }

  /** A charge can carry a second dispute before the first is decided, and the commission on it waits for every one of them. */
  async #hasAnotherUndecidedDispute(dispute: Stripe.Dispute): Promise<boolean> {
    const disputes = await this.stripe.disputes.list({ charge: this.#chargeIdOf(dispute), limit: 100 });

    return disputes.data.some(other => other.id !== dispute.id && !DECIDED_DISPUTE_STATUSES.has(other.status));
  }

  async #findDisputedTransactionAndLock(dispute: Stripe.Dispute): Promise<StripeTransactionOutput | undefined> {
    const chargeId = this.#chargeIdOf(dispute);
    const transaction = await this.stripeTransactionRepository.findOneByAndLock({ stripeChargeId: chargeId });

    if (!transaction) {
      this.loggerService.warn({ event: "CHARGE_DISPUTE_NO_TRANSACTION", chargeId, disputeId: dispute.id, status: dispute.status });
    }

    return transaction;
  }

  #chargeIdOf(dispute: Stripe.Dispute): string {
    return typeof dispute.charge === "string" ? dispute.charge : dispute.charge.id;
  }

  async recordCouponClaim(params: {
    userId: string;
    organizationId?: string;
    amount: number;
    currency: string;
    couponId: string;
    promotionCodeId?: string;
    invoiceId?: string;
    description: string;
  }): Promise<StripeTransactionOutput> {
    return this.stripeTransactionRepository.create({
      userId: params.userId,
      organizationId: params.organizationId,
      type: "coupon_claim",
      status: "pending",
      amount: params.amount,
      currency: params.currency,
      stripeCouponId: params.couponId,
      stripePromotionCodeId: params.promotionCodeId,
      stripeInvoiceId: params.invoiceId,
      description: params.description
    });
  }
}
