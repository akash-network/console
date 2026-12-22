import createError from "http-errors";
import chunk from "lodash/chunk";
import Stripe from "stripe";
import { inject, singleton } from "tsyringe";

import { STRIPE_CLIENT } from "@src/billing/providers/stripe-client.provider";
import { AUTO_RECHARGE_METADATA_KEY, isCreatedByConsole } from "@src/billing/services/stripe-transaction/stripe-transaction.service";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";

/** Kept equal to the Add credits form, so a refusal counts the same whichever tab or browser the customer pays from. */
export const MAX_REFUSALS_PER_WINDOW = 5;

export const REFUSAL_WINDOW_MS = 30 * 60 * 1000;

export const REFUSALS_PER_PAYMENT_METHOD = 2;

export const PAYMENT_METHOD_REFUSED_ERROR_CODE = "payment_method_refused";

export const PAYMENTS_PAUSED_ERROR_CODE = "payments_paused";

const STRIPE_PAGE_SIZE = 100;

const MAX_LISTED_SETUP_INTENTS = 1000;

/** Caps the Stripe calls one read makes, at the cost of missing earlier refusals on a setup intent that later succeeded and has this many newer ones. */
const MAX_INSPECTED_SETUP_INTENTS = 20;

const SETUP_INTENT_CANCEL_BATCH_SIZE = 10;

const AUTHENTICATION_FAILURE_CODES = new Set(["payment_intent_authentication_failure", "setup_intent_authentication_failure"]);

const MS_PER_SECOND = 1000;

/** A setup intent in any of these can still be confirmed, including one left waiting on 3D Secure. */
const CONFIRMABLE_SETUP_INTENT_STATUSES: ReadonlySet<Stripe.SetupIntent.Status> = new Set([
  "requires_payment_method",
  "requires_confirmation",
  "requires_action"
]);

export interface PaymentRefusals {
  refusedPaymentMethodIds: string[];
  pausedUntil: Date | null;
}

interface Refusal {
  paymentMethodId?: string;
  refusedAt: number;
}

/** Reads the customer's recent payments and card setups from Stripe, so refusals are remembered across tabs and devices without a table of our own. */
@singleton()
export class PaymentRefusalService {
  private readonly logger: ReturnType<CreateLogger>;

  constructor(
    @inject(STRIPE_CLIENT) private readonly stripe: Stripe,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.logger = createLogger({ context: PaymentRefusalService.name });
  }

  async findRecentRefusals(customerId: string): Promise<PaymentRefusals> {
    const refusals = await this.#listRefusalsSinceLastPayment(customerId, Date.now());

    return {
      refusedPaymentMethodIds: findRefusedPaymentMethodIds(refusals),
      pausedUntil: findPauseEnd(refusals)
    };
  }

  async assertMayCharge(customerId: string, paymentMethodId: string): Promise<void> {
    const { refusedPaymentMethodIds, pausedUntil } = await this.findRecentRefusals(customerId);

    if (pausedUntil) throw paymentsPausedError(pausedUntil);

    if (refusedPaymentMethodIds.includes(paymentMethodId)) {
      throw createError(402, "Your bank refused this payment method. Try a different card or payment method.", {
        errorCode: PAYMENT_METHOD_REFUSED_ERROR_CODE,
        errorType: "payment_error"
      });
    }
  }

  async assertMayAddPaymentMethod(customerId: string): Promise<void> {
    const { pausedUntil } = await this.findRecentRefusals(customerId);

    if (pausedUntil) throw paymentsPausedError(pausedUntil);
  }

  /** The browser confirms a setup intent with Stripe directly, so only canceling it stops further attempts on one it already holds. */
  async cancelOpenSetupsWhilePaused(customerId: string): Promise<void> {
    const { pausedUntil } = await this.findRecentRefusals(customerId);
    if (!pausedUntil) return;

    const setupIntents = await this.#listSetupIntents(customerId);
    const confirmable = setupIntents.filter(setupIntent => CONFIRMABLE_SETUP_INTENT_STATUSES.has(setupIntent.status));

    for (const batch of chunk(confirmable, SETUP_INTENT_CANCEL_BATCH_SIZE)) {
      await Promise.all(batch.map(({ id }) => this.#cancelSetupIntent(id)));
    }
  }

  async #cancelSetupIntent(id: string): Promise<void> {
    try {
      await this.stripe.setupIntents.cancel(id);
    } catch (error) {
      this.logger.warn({ event: "PAUSED_SETUP_INTENT_CANCEL_FAILED", setupIntentId: id, error });
    }
  }

  async #listRefusalsSinceLastPayment(customerId: string, now: number): Promise<Refusal[]> {
    const windowStart = Math.floor((now - REFUSAL_WINDOW_MS) / MS_PER_SECOND);
    const [{ data }, setupAttempts] = await Promise.all([
      this.stripe.paymentIntents.list({ customer: customerId, created: { gt: windowStart }, limit: STRIPE_PAGE_SIZE }),
      this.#listSetupAttempts(customerId, windowStart)
    ]);
    const paymentIntents = data.filter(paymentIntent => isCreatedByConsole(paymentIntent) && paymentIntent.metadata[AUTO_RECHARGE_METADATA_KEY] !== "true");
    const lastPaidAt = Math.max(0, ...paymentIntents.filter(paymentIntent => paymentIntent.status === "succeeded").map(paymentIntent => paymentIntent.created));

    const refusedCharges = paymentIntents
      .filter(paymentIntent => paymentIntent.status !== "succeeded" && isRefusedByPaymentMethod(paymentIntent.last_payment_error))
      .map(paymentIntent => ({ paymentMethodId: refusedPaymentMethodIdOf(paymentIntent), created: paymentIntent.created }));
    const refusedSetups = setupAttempts
      .filter(setupAttempt => isRefusedByPaymentMethod(setupAttempt.setup_error))
      .map(setupAttempt => ({ paymentMethodId: undefined, created: setupAttempt.created }));

    return [...refusedCharges, ...refusedSetups]
      .filter(({ created }) => created > lastPaidAt)
      .map(({ paymentMethodId, created }) => ({ paymentMethodId, refusedAt: created * MS_PER_SECOND }));
  }

  /** A setup intent keeps only its last error, so every refusal of a new payment method is read from its setup attempts. */
  async #listSetupAttempts(customerId: string, windowStart: number): Promise<Stripe.SetupAttempt[]> {
    const setupIntents = await this.#listSetupIntents(customerId);
    const inspected = setupIntents
      .map(toLatestAttempt)
      .filter(latest => latest.attemptedAt > windowStart)
      .sort((a, b) => Number(b.isRefused) - Number(a.isRefused) || b.attemptedAt - a.attemptedAt)
      .slice(0, MAX_INSPECTED_SETUP_INTENTS);

    const attemptLists = await Promise.all(
      inspected.map(({ id }) => this.stripe.setupAttempts.list({ setup_intent: id, created: { gt: windowStart }, limit: STRIPE_PAGE_SIZE }))
    );

    return attemptLists.flatMap(attemptList => attemptList.data);
  }

  #listSetupIntents(customerId: string): Promise<Stripe.SetupIntent[]> {
    return this.stripe.setupIntents
      .list({ customer: customerId, limit: STRIPE_PAGE_SIZE, expand: ["data.latest_attempt"] })
      .autoPagingToArray({ limit: MAX_LISTED_SETUP_INTENTS });
  }
}

/** Matches the Add credits form: only the card or its 3D Secure check refusing counts, not a processing or request error. */
function isRefusedByPaymentMethod(error: { type: string; code?: string } | null): boolean {
  return error?.type === "card_error" || (!!error?.code && AUTHENTICATION_FAILURE_CODES.has(error.code));
}

function toLatestAttempt({ id, latest_attempt }: Stripe.SetupIntent) {
  const attempt = typeof latest_attempt === "string" ? null : latest_attempt;
  return { id, attemptedAt: attempt?.created ?? 0, isRefused: isRefusedByPaymentMethod(attempt?.setup_error ?? null) };
}

function refusedPaymentMethodIdOf(paymentIntent: Stripe.PaymentIntent): string | undefined {
  const paymentMethod = paymentIntent.last_payment_error?.payment_method ?? paymentIntent.payment_method;
  return typeof paymentMethod === "string" ? paymentMethod : paymentMethod?.id;
}

function findRefusedPaymentMethodIds(refusals: Refusal[]): string[] {
  const refusalCounts = new Map<string, number>();

  for (const { paymentMethodId } of refusals) {
    if (paymentMethodId) refusalCounts.set(paymentMethodId, (refusalCounts.get(paymentMethodId) ?? 0) + 1);
  }

  return [...refusalCounts].filter(([, count]) => count >= REFUSALS_PER_PAYMENT_METHOD).map(([paymentMethodId]) => paymentMethodId);
}

function findPauseEnd(refusals: Refusal[]): Date | null {
  if (refusals.length < MAX_REFUSALS_PER_WINDOW) return null;
  const refusalTimes = refusals.map(refusal => refusal.refusedAt).sort((a, b) => a - b);
  return new Date(refusalTimes[refusalTimes.length - MAX_REFUSALS_PER_WINDOW] + REFUSAL_WINDOW_MS);
}

function paymentsPausedError(pausedUntil: Date) {
  return createError(429, "Too many payments were refused in a short time. Please try again later.", {
    errorCode: PAYMENTS_PAUSED_ERROR_CODE,
    errorType: "payment_error",
    headers: { "Retry-After": String(Math.ceil((pausedUntil.getTime() - Date.now()) / MS_PER_SECOND)) }
  });
}
