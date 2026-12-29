"use client";

import type { FormEventHandler } from "react";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Label,
  LoadingButton,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton
} from "@akashnetwork/ui/components";

import type { AddCreditsAmountValue } from "@src/components/billing-usage/AddCreditsAmountFields/AddCreditsAmountFields";
import { AddCreditsAmountFields } from "@src/components/billing-usage/AddCreditsAmountFields/AddCreditsAmountFields";
import { suggestedPresetAmountUsd } from "@src/components/billing-usage/AddCreditsAmountFields/presetAmounts";
import type {
  PaymentFormLoadError,
  PaymentMethodSetupFailure,
  PaymentMethodSetupResult,
  PaymentMethodSourceHandle
} from "@src/components/billing-usage/AddCreditsNewPaymentMethodFields/AddCreditsNewPaymentMethodFields";
import { AddCreditsNewPaymentMethodFields } from "@src/components/billing-usage/AddCreditsNewPaymentMethodFields/AddCreditsNewPaymentMethodFields";
import {
  AddCreditsWalletButton,
  PAYMENTS_PAUSED_CODE,
  type WalletPaymentSource
} from "@src/components/billing-usage/AddCreditsWalletButton/AddCreditsWalletButton";
import { FirstPurchaseBonusAlert } from "@src/components/billing-usage/FirstPurchaseBonusAlert/FirstPurchaseBonusAlert";
import { getPaymentMethodDisplay } from "@src/components/shared/PaymentMethodCard/PaymentMethodCard";
import { ThreeDSecurePopup } from "@src/components/shared/PaymentMethodForm/ThreeDSecurePopup";
import { useActiveOrganization } from "@src/context/OrganizationProvider/OrganizationProvider";
import { usePaymentPolling } from "@src/context/PaymentPollingProvider";
import { useServices } from "@src/context/ServicesProvider";
import { useWallet } from "@src/context/WalletProvider";
import { use3DSecure } from "@src/hooks/use3DSecure";
import { useManagedWallet } from "@src/hooks/useManagedWallet";
import { useUser } from "@src/hooks/useUser";
import { useWalletBalance } from "@src/hooks/useWalletBalance";
import { usePaymentMethodsQuery, usePaymentMutations, useRecentPaymentRefusalsQuery, useRefreshPaymentMethods, useSetupIntentMutation } from "@src/queries";
import type { StripeErrorInfo } from "@src/utils/stripeErrorHandler";
import { handleStripeError } from "@src/utils/stripeErrorHandler";
import type { UnansweredStage } from "./UnansweredPaymentNotices/UnansweredPaymentNotices";
import { EarlierPaymentNotice, SlowPaymentNotice } from "./UnansweredPaymentNotices/UnansweredPaymentNotices";
import { useEarlierPayment } from "./useEarlierPayment/useEarlierPayment";
import { REFUSALS_PER_PAYMENT_METHOD, usePaymentRefusals } from "./usePaymentRefusals/usePaymentRefusals";
import { useTopUpAttemptKey } from "./useTopUpAttemptKey/useTopUpAttemptKey";
import { waitForSettledTransaction } from "./waitForSettledTransaction/waitForSettledTransaction";

/** Sentinel Select value for entering a new card instead of charging a saved method. */
const NEW_CARD = "new";

/** Issuer declines such as `generic_decline` and `fraudulent` share this code on setup and on charge, where the API hides the finer decline code. */
const BANK_REFUSAL_CODE = "card_declined";

/** Stripe already reports a first decline inline, so the form only steps in once the bank refuses a new card twice in a row. */
const NEW_CARD_REFUSALS_BEFORE_RESET = 2;

const CARD_ERROR_TYPE = "card_error";

const VALIDATION_ERROR_TYPE = "validation_error";

const PAYMENT_METHOD_REFUSED_CODE = "payment_method_refused";

const SETUP_AUTHENTICATION_FAILURE_CODE = "setup_intent_authentication_failure";

/** What Stripe answers for a setup intent the API canceled when it paused payments. */
const SPENT_SETUP_INTENT_CODE = "setup_intent_unexpected_state";

const MS_PER_MINUTE = 60_000;

const BANK_REFUSED_MESSAGE = "Your bank refused this card. Try a different card or payment method.";

const BANK_REFUSAL: StripeErrorInfo = { message: BANK_REFUSED_MESSAGE };

const SECURITY_CODE_REFUSAL_CODE = "incorrect_cvc";

const PAYMENT_IN_PROGRESS_CODE = "payment_in_progress";

const PAYMENT_FORM_LOAD_TIMEOUT_MS = 10_000;

/** The card form downloads about 2 MB of Stripe assets, which a slow phone connection can need well over 10 s for. */
const PAYMENT_FORM_LOAD_STALLED_MS = 30_000;

/** A card form that fails to load again after a Retry is most likely blocked by the browser, so Retry is no longer offered. */
const PAYMENT_FORM_LOAD_FAILURES_BEFORE_BLOCKED = 2;

/** Every payment that got an answer in production had it within 24 s. */
const SLOW_PAYMENT_MS = 30_000;

export const DEPENDENCIES = {
  AddCreditsAmountFields,
  AddCreditsNewPaymentMethodFields,
  AddCreditsWalletButton,
  FirstPurchaseBonusAlert,
  ThreeDSecurePopup,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  useSetupIntentMutation,
  usePaymentMethodsQuery,
  usePaymentMutations,
  usePaymentPolling,
  useRecentPaymentRefusalsQuery,
  useRefreshPaymentMethods,
  useServices,
  useWallet,
  useWalletBalance,
  use3DSecure,
  useUser,
  useManagedWallet,
  useActiveOrganization,
  useTopUpAttemptKey,
  useEarlierPayment,
  usePaymentRefusals,
  // eslint-disable-next-line akash/dependencies-component-or-hook
  getPaymentMethodDisplay,
  // eslint-disable-next-line akash/dependencies-component-or-hook
  handleStripeError,
  // eslint-disable-next-line akash/dependencies-component-or-hook
  waitForSettledTransaction
};

interface AddCreditsFormProps {
  onDone: (amount: number, bonusAmount?: number) => void;
  onProcessingChange?: (isProcessing: boolean) => void;
  context?: string;
  deploymentDailyCostUsd?: number;
  isSmallestTopUpStated?: boolean;
  dependencies?: typeof DEPENDENCIES;
}

interface PaymentAnalytics {
  amount: number;
  type: string;
  isSavedMethod: boolean;
  context?: string;
}

type ThreeDSecureResult = "succeeded" | "failed";

type PaymentFailureStage = "payment_method_setup" | "charge_declined" | "charge_error" | "three_d_secure" | "confirmation_timeout" | "trial_activation_timeout";

type UnansweredReason = "slow" | "stopped_waiting" | "left_page";

type PaymentFormLoadFailure = PaymentFormLoadError | "timeout" | "stalled";

interface PaymentFormLoad {
  attempt: number;
  status: "loading" | "slow" | "stalled" | "ready" | "failed";
  failure?: PaymentFormLoadError;
  failedLoads: number;
}

interface PaymentFailureDetails extends PaymentMethodSetupFailure {
  httpStatus?: number;
}

interface PendingCharge {
  paymentMethodId: string;
  amount: number;
  wasTrialing: boolean;
  idempotencyKey: string;
  analytics: PaymentAnalytics;
  transactionId?: string;
}

/**
 * Orchestrates the Add Credits flow. Saved payment methods are offered when
 * the user has any (default pre-selected), with new-card entry as a fallback
 * or explicit choice. On submit it resolves the payment method (saved id, or
 * the swappable child for a new card), stores it as a pending charge and fires
 * confirmPayment once — the managed wallet may still be provisioning, in which
 * case the server replies with a retriable `wallet_provisioning` 409 that the
 * payment mutation retries with backoff until activation lands. A 409
 * `payment_in_progress` means an earlier request is still charging the same
 * attempt, so the form keeps the charge locked and polls for its settlement
 * instead of failing. It hands off to the 3D Secure popup when required,
 * then waits for payment polling to confirm settlement before notifying the caller
 * through onDone. A poll that exhausts without confirmation is NOT completion:
 * the charge may still settle, so the form releases its in-flight state
 * without onDone and the attempt stays replayable. A new card is confirmed
 * against its SetupIntent only once: retries after a failed charge reuse the
 * saved payment method instead of re-confirming a consumed intent. Each charge
 * carries a replay-safe idempotency key managed by useTopUpAttemptKey.
 */
export function AddCreditsForm({
  onDone,
  onProcessingChange,
  context,
  deploymentDailyCostUsd,
  isSmallestTopUpStated,
  dependencies: d = DEPENDENCIES
}: AddCreditsFormProps) {
  const { data: setupIntent, mutate: createSetupIntent, status: setupIntentStatus, reset: resetSetupIntent } = d.useSetupIntentMutation();
  const { user } = d.useUser();
  const { pollForPayment, isPolling, lastOutcome } = d.usePaymentPolling();
  const { stripe, analyticsService, api, queryClient } = d.useServices();
  const { isTrialing, topUpMinAmountUsd } = d.useWallet();
  const { balance, refetch: refetchBalance } = d.useWalletBalance();
  const { refetch: refetchManagedWallet } = d.useManagedWallet();
  const refreshPaymentMethods = d.useRefreshPaymentMethods();
  const { data: paymentMethods, isLoading: isLoadingMethods, isError: isMethodsError } = d.usePaymentMethodsQuery();
  const {
    confirmPayment: { mutateAsync: confirmPayment }
  } = d.usePaymentMutations();
  const { activeOrganization, isLoading: isLoadingOrganization, isError: isOrganizationUnavailable } = d.useActiveOrganization();
  const attempt = d.useTopUpAttemptKey({ organizationId: activeOrganization?.id });
  const { data: recentRefusals, isLoading: isLoadingRecentRefusals } = d.useRecentPaymentRefusalsQuery();
  const refusals = d.usePaymentRefusals(user?.id, recentRefusals);

  const [amountInput, setAmountInput] = useState<AddCreditsAmountValue>(() => ({
    predefinedAmount: suggestedPresetAmountUsd(deploymentDailyCostUsd)?.toString(),
    customAmount: ""
  }));
  const [selectedMethodId, setSelectedMethodId] = useState<string | undefined>(undefined);
  const [charge, setCharge] = useState<PendingCharge | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorAction, setErrorAction] = useState<string | null>(null);
  const [isSecurityCodeRefused, setIsSecurityCodeRefused] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isWalletOpen, setIsWalletOpen] = useState(false);
  const [walletMethod, setWalletMethod] = useState<{ paymentMethodId: string; type: string } | null>(null);
  const [paymentFormLoad, setPaymentFormLoad] = useState<PaymentFormLoad>({ attempt: 0, status: "loading", failedLoads: 0 });
  const [isWalletAvailable, setIsWalletAvailable] = useState(false);
  const [waitingOn, setWaitingOn] = useState<UnansweredStage | null>(null);
  const [isWaitingLong, setIsWaitingLong] = useState(false);
  const submittingRef = useRef(false);
  /** Counts the payments started, so an answer that arrives after the user stopped waiting for it is told apart from the current one. */
  const paymentRunRef = useRef(0);
  const submittedPaymentRef = useRef<{ analytics: PaymentAnalytics; at: number } | null>(null);

  const paymentMethodRef = useRef<PaymentMethodSourceHandle>(null);
  /** Payment method already confirmed against the current SetupIntent; reused on retry because a SetupIntent can only be confirmed once. */
  const confirmedNewCardRef = useRef<{ paymentMethodId: string } | null>(null);
  /** Last payment-method type reported to analytics, so the payment element's frequent change events don't re-fire the same type. */
  const lastPaymentTypeRef = useRef<string | null>(null);
  const wasPollingRef = useRef<boolean>(false);
  /** The charge awaiting 3D Secure, read by the 3DS callbacks which fire outside the charge flow. */
  const threeDSecureChargeRef = useRef<PendingCharge | null>(null);
  const consecutiveNewCardRefusalsRef = useRef(0);
  /** The new card's last refusal, which Stripe repeats as a form error while the same card stays in the card form. */
  const lastNewCardRefusalRef = useRef<PaymentMethodSetupFailure | null>(null);
  /** The payment element reloads with every new SetupIntent, so readiness is reported for the first load only. */
  const paymentFormReadyTrackedRef = useRef(false);
  /** Called by the ready callback itself, since the card form can report ready after a timeout is due but before a re-render clears it. */
  const stopPaymentFormLoadTimersRef = useRef<() => void>();
  const [openedAt] = useState(() => performance.now());

  const amount = useMemo(() => Number(amountInput.predefinedAmount || amountInput.customAmount) || 0, [amountInput.predefinedAmount, amountInput.customAmount]);
  const amountError = amount > 0 && amount < topUpMinAmountUsd ? `Minimum amount is $${topUpMinAmountUsd}` : undefined;
  const isSetupLoading = setupIntentStatus === "pending" || setupIntentStatus === "idle";
  const isNewCard = selectedMethodId === NEW_CARD || (selectedMethodId === undefined && !isLoadingMethods && !paymentMethods?.length);
  const isPaused = refusals.pausedUntil !== null;
  const isCardFormWithheld = isPaused && !setupIntent;
  const isPaymentFormLoading = isNewCard && !isCardFormWithheld && setupIntentStatus !== "error" && paymentFormLoad.status === "loading";
  const isPaymentFormSlow = isNewCard && !isCardFormWithheld && setupIntentStatus !== "error" && paymentFormLoad.status === "slow";
  const isPaymentFormStalled = isNewCard && !isCardFormWithheld && setupIntentStatus !== "error" && paymentFormLoad.status === "stalled";
  const isPaymentFormPending = isPaymentFormLoading || isPaymentFormSlow;
  const hasPaymentFormFailed = isNewCard && paymentFormLoad.status === "failed";
  const isPaymentFormBlocked =
    hasPaymentFormFailed && (paymentFormLoad.failure === "script_blocked" || paymentFormLoad.failedLoads >= PAYMENT_FORM_LOAD_FAILURES_BEFORE_BLOCKED);
  const isBusy = isProcessing || isWalletOpen;
  const refreshPaidBalance = useCallback(() => {
    refetchBalance();
    void refetchManagedWallet();
  }, [refetchBalance, refetchManagedWallet]);
  const earlier = d.useEarlierPayment({
    userId: user?.id,
    isPayerKnown: !isLoadingOrganization && !isOrganizationUnavailable,
    stripe,
    attempt,
    onPaid: refreshPaidBalance
  });
  const isEarlierPaymentUncheckable = isOrganizationUnavailable && !!user?.id && !!attempt.getUnresolved(user.id)?.sentAt;
  const isAwaitingPayer = isLoadingOrganization || isEarlierPaymentUncheckable;
  const canPayOnceAmountIsChosen =
    !isBusy && !isPaused && !isAwaitingPayer && !isLoadingMethods && (isNewCard ? paymentFormLoad.status === "ready" : selectedMethodId !== undefined);
  const pendingWallet = user?.id ? attempt.getWalletAttempt({ userId: user.id, amount }) : null;
  const pendingWalletId = pendingWallet?.paymentMethodId;
  const pendingWalletType = pendingWallet?.type;

  useEffect(
    function restorePendingWallet() {
      if (!pendingWalletId || !pendingWalletType) return;
      setWalletMethod({ paymentMethodId: pendingWalletId, type: pendingWalletType });
      setSelectedMethodId(pendingWalletId);
    },
    [pendingWalletId, pendingWalletType]
  );

  useEffect(
    function selectDefaultMethodOnce() {
      if (selectedMethodId !== undefined || isLoadingMethods || isLoadingRecentRefusals) return;
      const unrefusedMethods = paymentMethods?.filter(method => refusals.countFor(method.id) === 0 && !refusals.isRefusedRepeatedly(method.id));
      setSelectedMethodId(
        unrefusedMethods?.find(method => method.type === "link")?.id ??
          unrefusedMethods?.find(method => method.isDefault)?.id ??
          unrefusedMethods?.[0]?.id ??
          NEW_CARD
      );
    },
    [selectedMethodId, isLoadingMethods, isLoadingRecentRefusals, paymentMethods, refusals]
  );

  useEffect(
    function createSetupIntentForNewCard() {
      if (isNewCard && !isPaused && setupIntentStatus === "idle") {
        createSetupIntent();
      }
    },
    [isNewCard, isPaused, setupIntentStatus, createSetupIntent]
  );

  const refreshRecentRefusals = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: api.v1.listPaymentMethodRefusals.getKey() });
  }, [queryClient, api]);

  useEffect(
    function recoverFromARefusedSetupIntent() {
      if (setupIntentStatus !== "error") return;
      if (isPaused) resetSetupIntent();
      else refreshRecentRefusals();
    },
    [setupIntentStatus, isPaused, resetSetupIntent, refreshRecentRefusals]
  );

  const trackPaymentFailed = useCallback(
    (analytics: PaymentAnalytics | null, stage: PaymentFailureStage, details?: PaymentFailureDetails) => {
      analyticsService.track("add_credits_payment_failed", { category: "billing", ...analytics, stage, ...details });
    },
    [analyticsService]
  );

  const leadWithNewPaymentMethod = useCallback(() => {
    lastPaymentTypeRef.current = null;
    confirmedNewCardRef.current = null;
    lastNewCardRefusalRef.current = null;
    resetSetupIntent();
    setPaymentFormLoad(restartPaymentFormLoad);
    setSelectedMethodId(NEW_CARD);
  }, [resetSetupIntent]);

  const replaceSpentCardForm = () => {
    leadWithNewPaymentMethod();
    setError("The card form expired. Please enter your card again.");
  };

  const findNewCardRefusal = (failure: PaymentMethodSetupFailure): PaymentMethodSetupFailure | null => {
    if (isRefusedByStripe(failure)) return failure;
    return repeatsRefusal(failure, lastNewCardRefusalRef.current) ? lastNewCardRefusalRef.current : null;
  };

  /** The API counts a refused setup from Stripe's records, so rereading them shows a pause reached across tabs and devices. */
  const recordRefusedSetup = () => {
    refusals.record();
    refreshRecentRefusals();
  };

  const recordNewCardSetup = (result: PaymentMethodSetupResult) => {
    const refusal = "failure" in result ? findNewCardRefusal(result.failure) : null;
    lastNewCardRefusalRef.current = refusal;
    if (refusal) recordRefusedSetup();
    consecutiveNewCardRefusalsRef.current = refusal && isBankRefusal(refusal) ? consecutiveNewCardRefusalsRef.current + 1 : 0;
    if (consecutiveNewCardRefusalsRef.current < NEW_CARD_REFUSALS_BEFORE_RESET) return;

    consecutiveNewCardRefusalsRef.current = 0;
    leadWithNewPaymentMethod();
    setError(BANK_REFUSED_MESSAGE);
  };

  const describeSelectedPayment = (): PaymentAnalytics => {
    if (isNewCard) {
      return { amount, type: lastPaymentTypeRef.current ?? "card", isSavedMethod: false, context };
    }
    const savedMethod = paymentMethods?.find(method => method.id === selectedMethodId);
    const type = walletMethod && walletMethod.paymentMethodId === selectedMethodId ? walletMethod.type : toPaymentMethodType(savedMethod?.type ?? "unknown");
    return { amount, type, isSavedMethod: true, context };
  };

  const trackPaymentUnanswered = useCallback(
    (stage: UnansweredStage | "confirmation_unanswered", reason: UnansweredReason) => {
      const submitted = submittedPaymentRef.current;
      analyticsService.track("add_credits_payment_unanswered", {
        category: "billing",
        ...submitted?.analytics,
        stage,
        reason,
        secondsWaited: submitted && Math.round((performance.now() - submitted.at) / 1000)
      });
    },
    [analyticsService]
  );

  /** The API charges an attempt at most once however often it is retried, but any other payment is a charge of its own. */
  const isAnotherPayment = (userId: string, wallet?: WalletPaymentSource) => {
    const unresolved = attempt.getUnresolved(userId);
    if (!unresolved) return false;
    const paymentMethodId = isNewCard ? confirmedNewCardRef.current?.paymentMethodId : selectedMethodId;
    return !!wallet || unresolved.amount !== amount || unresolved.paymentMethodId !== paymentMethodId;
  };

  const stopWaiting = () => {
    if (!waitingOn) return;
    paymentRunRef.current += 1;
    submittingRef.current = false;
    trackPaymentUnanswered(waitingOn, "stopped_waiting");
    setWaitingOn(null);
    setCharge(null);
    setIsWalletOpen(false);
    setIsProcessing(false);
    if (waitingOn === "setup_unanswered" && isNewCard) leadWithNewPaymentMethod();
    earlier.watch();
  };

  const purchase = async (wallet?: WalletPaymentSource) => {
    if (
      !user?.id ||
      amount < topUpMinAmountUsd ||
      isProcessing ||
      isPaused ||
      isAwaitingPayer ||
      submittingRef.current ||
      (wallet && attempt.getWalletAttempt({ userId: user.id, amount }))
    ) {
      return;
    }

    submittingRef.current = true;
    const paymentRun = ++paymentRunRef.current;
    setError(null);
    setErrorAction(null);
    setIsSecurityCodeRefused(false);
    setIsProcessing(true);

    if (isAnotherPayment(user.id, wallet) && (await earlier.holdsAnotherPayment())) {
      submittingRef.current = false;
      setIsProcessing(false);
      return;
    }
    earlier.dismiss();

    const analytics: PaymentAnalytics = wallet ? { amount, type: wallet.type, isSavedMethod: false, context } : describeSelectedPayment();
    if (wallet) analyticsService.track("add_credits_payment_method_selected", { category: "billing", type: wallet.type });
    submittedPaymentRef.current = { analytics, at: performance.now() };
    analyticsService.track("add_credits_payment_submitted", { category: "billing", ...analytics });

    let paymentMethodId = selectedMethodId;

    try {
      if (wallet || isNewCard) {
        let paymentMethod = wallet ? null : confirmedNewCardRef.current;
        if (!paymentMethod) {
          setWaitingOn("setup_unanswered");
          earlier.rememberSetup(amount);
          const setupResult: PaymentMethodSetupResult = (await (wallet ?? paymentMethodRef.current)?.addPaymentMethod()) ?? {
            failure: { errorType: "form_not_ready" }
          };
          if (paymentRun !== paymentRunRef.current) {
            if ("paymentMethodId" in setupResult) void refreshPaymentMethods();
            return;
          }
          setWaitingOn(null);
          earlier.forgetSetup();
          if (!wallet) recordNewCardSetup(setupResult);
          if ("failure" in setupResult) {
            trackPaymentFailed(analytics, "payment_method_setup", setupResult.failure);
            if (wallet && isRefusedByStripe(setupResult.failure)) recordRefusedSetup();
            if (wallet && setupResult.failure.errorCode === PAYMENTS_PAUSED_CODE) refreshRecentRefusals();
            if (!wallet && setupResult.failure.errorCode === SPENT_SETUP_INTENT_CODE) replaceSpentCardForm();
            setIsProcessing(false);
            return;
          }
          paymentMethod = setupResult;
          if (!wallet) confirmedNewCardRef.current = paymentMethod;
        }
        paymentMethodId = paymentMethod.paymentMethodId;
        if (wallet) {
          setWalletMethod({ ...paymentMethod, type: wallet.type });
          setSelectedMethodId(paymentMethodId);
        }
      }
    } catch {
      if (paymentRun !== paymentRunRef.current) return;
      setWaitingOn(null);
      earlier.forgetSetup();
      trackPaymentFailed(analytics, "payment_method_setup");
      setError("Couldn't prepare your payment. Please check your connection and try again.");
      setIsProcessing(false);
      return;
    } finally {
      if (paymentRun === paymentRunRef.current) submittingRef.current = false;
    }

    if (!paymentMethodId) {
      setIsProcessing(false);
      return;
    }

    const pendingCharge: PendingCharge = {
      paymentMethodId,
      amount,
      wasTrialing: isTrialing,
      idempotencyKey: attempt.resolve({
        userId: user.id,
        amount,
        paymentMethodId,
        walletType: wallet?.type ?? (walletMethod?.paymentMethodId === paymentMethodId ? walletMethod.type : undefined)
      }),
      analytics
    };
    setCharge(pendingCharge);
    void performCharge(pendingCharge, paymentRun);
  };

  const submit: FormEventHandler<HTMLFormElement> = async e => {
    e.preventDefault();
    if (!isWalletOpen) await purchase();
  };

  /** An exhausted poll leaves the charge outcome unknown: it may still settle, so the attempt key and confirmed card survive for a replay-safe retry while the in-flight form state is released. */
  const releaseChargeKeepingAttempt = useCallback(() => {
    setCharge(null);
    setIsProcessing(false);
    setError("Your payment is still processing. There is no need to pay again. Your balance will update once it completes.");
  }, []);

  const finalizeFailure = useCallback(
    (message: string, userAction?: string | null) => {
      setCharge(null);
      setIsProcessing(false);
      setError(message);
      setErrorAction(userAction ?? null);

      if (confirmedNewCardRef.current) {
        // confirmSetup already saved the card even though the charge failed; surface it in the saved-methods list.
        refreshPaymentMethods();
      }
    },
    [refreshPaymentMethods]
  );

  const stopForPausedPayments = useCallback(() => {
    setCharge(null);
    setIsProcessing(false);
    if (confirmedNewCardRef.current) refreshPaymentMethods();
    refreshRecentRefusals();
  }, [refreshPaymentMethods, refreshRecentRefusals]);

  const moveOffRefusedMethod = useCallback(
    ({ message, userAction }: StripeErrorInfo = BANK_REFUSAL) => {
      finalizeFailure(message, userAction);
      leadWithNewPaymentMethod();
    },
    [finalizeFailure, leadWithNewPaymentMethod]
  );

  const failRefusedCharge = useCallback(
    (paymentMethodId: string, refusal: StripeErrorInfo, repeatedRefusal?: StripeErrorInfo) => {
      refreshRecentRefusals();
      if (refusals.record(paymentMethodId) >= REFUSALS_PER_PAYMENT_METHOD) {
        moveOffRefusedMethod(repeatedRefusal);
      } else {
        finalizeFailure(refusal.message, refusal.userAction);
      }
    },
    [refusals, refreshRecentRefusals, moveOffRefusedMethod, finalizeFailure]
  );

  const trackThreeDSecureCompleted = (result: ThreeDSecureResult) => {
    analyticsService.track("add_credits_3ds_completed", { category: "billing", ...threeDSecureChargeRef.current?.analytics, result });
  };

  const threeDSecure = d.use3DSecure({
    onSuccess: function onThreeDSecureSuccess() {
      trackThreeDSecureCompleted("succeeded");
      pollForPayment();
    },
    onError: function onThreeDSecureError(message, isDecline) {
      const pending = threeDSecureChargeRef.current;
      trackThreeDSecureCompleted("failed");
      trackPaymentFailed(pending?.analytics ?? null, "three_d_secure");
      if (pending && isDecline) {
        failRefusedCharge(pending.paymentMethodId, { message });
      } else {
        finalizeFailure(message);
      }
    },
    showSuccessMessage: false,
    showErrorMessage: false
  });

  /** A replayed attempt the webhook already credited settles polling against the pre-charge baseline: the balance rose before polling started, so the default start-of-poll snapshot would never register an increase and the flow would time out. */
  const pollForAlreadyCreditedPayment = useCallback(
    (chargedAmount: number) => {
      pollForPayment({ initialBalance: balance ? balance.totalUsd - chargedAmount : null });
    },
    [pollForPayment, balance]
  );

  const performCharge = useCallback(
    async function performCharge(pending: PendingCharge, paymentRun: number) {
      if (!user?.id) return;

      setWaitingOn("charge_unanswered");
      try {
        const chargeResult = await confirmPayment({
          userId: user.id,
          paymentMethodId: pending.paymentMethodId,
          amount: pending.amount,
          idempotencyKey: pending.idempotencyKey
        });
        if (paymentRun !== paymentRunRef.current) return;
        setWaitingOn(null);
        setCharge(current => current && { ...current, transactionId: chargeResult.transactionId });

        if (chargeResult.requiresAction && chargeResult.clientSecret && chargeResult.paymentIntentId) {
          threeDSecureChargeRef.current = pending;
          analyticsService.track("add_credits_3ds_required", { category: "billing", ...pending.analytics });
          threeDSecure.start3DSecure({
            clientSecret: chargeResult.clientSecret,
            paymentIntentId: chargeResult.paymentIntentId,
            paymentMethodId: pending.paymentMethodId
          });
          return;
        }

        if (chargeResult.success) {
          if (chargeResult.transactionStatus === "succeeded") {
            pollForAlreadyCreditedPayment(pending.amount);
          } else {
            pollForPayment();
          }
          return;
        }

        trackPaymentFailed(pending.analytics, "charge_declined");
        failRefusedCharge(pending.paymentMethodId, { message: "Payment failed. Please try again." });
      } catch (err) {
        if (paymentRun !== paymentRunRef.current) return;
        setWaitingOn(null);
        const details = toPaymentFailureDetails(err);
        if (details.errorCode === PAYMENT_IN_PROGRESS_CODE) {
          pollForPayment();
          return;
        }

        attempt.clearIfConcluded(pending.idempotencyKey, err);
        if (isAnsweredByTheApi(details)) attempt.markAnswered(pending.idempotencyKey);
        trackPaymentFailed(pending.analytics, "charge_error", details);

        if (details.errorCode === PAYMENT_METHOD_REFUSED_CODE) {
          refreshRecentRefusals();
          moveOffRefusedMethod();
          return;
        }

        if (details.errorCode === PAYMENTS_PAUSED_CODE) {
          stopForPausedPayments();
          return;
        }

        if (isBankRefusal(details)) {
          refusals.record(pending.paymentMethodId);
          refreshRecentRefusals();
          moveOffRefusedMethod();
          return;
        }

        const stripeError = d.handleStripeError(err);
        if (details.errorCode === SECURITY_CODE_REFUSAL_CODE) {
          failRefusedCharge(pending.paymentMethodId, stripeError, stripeError);
          setIsSecurityCodeRefused(true);
        } else if (details.httpStatus === 402) {
          failRefusedCharge(pending.paymentMethodId, stripeError);
        } else {
          finalizeFailure(stripeError.message, stripeError.userAction);
        }
      }
    },
    [
      user?.id,
      confirmPayment,
      threeDSecure,
      pollForPayment,
      pollForAlreadyCreditedPayment,
      finalizeFailure,
      failRefusedCharge,
      moveOffRefusedMethod,
      refreshRecentRefusals,
      stopForPausedPayments,
      refusals,
      trackPaymentFailed,
      analyticsService,
      attempt,
      d
    ]
  );

  useEffect(
    function completeWhenPollingSettles() {
      const wasPolling = wasPollingRef.current;
      wasPollingRef.current = isPolling;

      if (!wasPolling || isPolling || !charge) return;

      if (lastOutcome !== "success") {
        trackPaymentFailed(charge.analytics, "confirmation_timeout");
        releaseChargeKeepingAttempt();
        return;
      }

      if (charge.wasTrialing && isTrialing) {
        trackPaymentFailed(charge.analytics, "trial_activation_timeout");
        finalizeFailure("Payment did not complete in time. Please try again.");
        return;
      }

      confirmedNewCardRef.current = null;
      attempt.clear(charge.idempotencyKey);
      refusals.clear();
      refreshRecentRefusals();
      setCharge(null);
      analyticsService.track("add_credits_purchased", { category: "billing", ...charge.analytics });
      void queryClient.invalidateQueries({ queryKey: api.v1.getFirstPurchaseBonus.getKey() });

      const { amount, transactionId } = charge;
      void (async function completeOnceThePaymentSettles() {
        const settledTransaction = transactionId ? await d.waitForSettledTransaction(stripe, transactionId) : undefined;
        void queryClient.invalidateQueries({ queryKey: api.v1.listStripeTransactions.getKey() });
        onDone(amount, (settledTransaction?.bonusAmount ?? 0) / 100);
        setIsProcessing(false);
      })();
    },
    [
      isPolling,
      lastOutcome,
      isTrialing,
      charge,
      releaseChargeKeepingAttempt,
      finalizeFailure,
      trackPaymentFailed,
      attempt,
      refusals,
      refreshRecentRefusals,
      onDone,
      stripe,
      analyticsService,
      api,
      queryClient,
      d
    ]
  );

  useEffect(
    function watchAnUnansweredPayment() {
      if (!waitingOn) return;
      const slowTimeout = setTimeout(() => {
        setIsWaitingLong(true);
        trackPaymentUnanswered(waitingOn, "slow");
      }, SLOW_PAYMENT_MS);
      return () => {
        clearTimeout(slowTimeout);
        setIsWaitingLong(false);
      };
    },
    [waitingOn, trackPaymentUnanswered]
  );

  useEffect(
    function recordAPaymentLeftUnanswered() {
      if (!isProcessing) return;
      const recordLeaving = () => {
        trackPaymentUnanswered(waitingOn ?? "confirmation_unanswered", "left_page");
        analyticsService.flush();
      };
      window.addEventListener("pagehide", recordLeaving);
      return () => window.removeEventListener("pagehide", recordLeaving);
    },
    [isProcessing, waitingOn, trackPaymentUnanswered, analyticsService]
  );

  useEffect(
    function reportProcessing() {
      onProcessingChange?.(isBusy);
    },
    [isBusy, onProcessingChange]
  );

  const changeSelectedMethod = useCallback(
    (methodId: string) => {
      if (methodId === NEW_CARD) {
        lastPaymentTypeRef.current = null;
        lastNewCardRefusalRef.current = null;
        setPaymentFormLoad(restartPaymentFormLoad);
        if (confirmedNewCardRef.current) {
          confirmedNewCardRef.current = null;
          resetSetupIntent();
        }
      }
      setSelectedMethodId(methodId);
      const method = methodId === NEW_CARD ? undefined : paymentMethods?.find(candidate => candidate.id === methodId);
      if (method && isSecurityCodeRefused) {
        setError(null);
        setErrorAction(null);
        setIsSecurityCodeRefused(false);
      }
      if (method) {
        analyticsService.track("add_credits_payment_method_selected", { category: "billing", type: toPaymentMethodType(method.type) });
      }
    },
    [resetSetupIntent, paymentMethods, isSecurityCodeRefused, analyticsService]
  );

  const trackAmountSelected = useCallback(
    (amount: number, isCustom: boolean) => {
      if (amount > 0) {
        analyticsService.track("add_credits_amount_selected", { category: "billing", amount, isCustom });
      }
    },
    [analyticsService]
  );

  const markPaymentFormReady = useCallback(() => {
    stopPaymentFormLoadTimersRef.current?.();
    setPaymentFormLoad(load => ({ ...load, status: "ready", failedLoads: 0 }));
    if (paymentFormReadyTrackedRef.current) return;
    paymentFormReadyTrackedRef.current = true;
    analyticsService.track("add_credits_payment_form_ready", {
      category: "billing",
      type: lastPaymentTypeRef.current ?? "card",
      msSinceOpen: Math.round(performance.now() - openedAt),
      context
    });
  }, [analyticsService, openedAt, context]);

  const failPaymentFormLoad = useCallback(
    (reason: PaymentFormLoadFailure) => {
      setPaymentFormLoad(load => {
        if (reason === "timeout") return { ...load, status: "slow" };
        if (reason === "stalled") return { ...load, status: "stalled" };
        return { ...load, status: "failed", failure: reason, failedLoads: load.failedLoads + 1 };
      });
      analyticsService.track("add_credits_payment_form_load_failed", {
        category: "billing",
        reason,
        msSinceOpen: Math.round(performance.now() - openedAt),
        context
      });
    },
    [analyticsService, openedAt, context]
  );

  useEffect(
    function watchAPendingPaymentForm() {
      if (!isPaymentFormPending) return;
      const slowTimeout = setTimeout(() => failPaymentFormLoad("timeout"), PAYMENT_FORM_LOAD_TIMEOUT_MS);
      const stalledTimeout = setTimeout(() => failPaymentFormLoad("stalled"), PAYMENT_FORM_LOAD_STALLED_MS);
      const stopTimers = () => {
        clearTimeout(slowTimeout);
        clearTimeout(stalledTimeout);
      };
      stopPaymentFormLoadTimersRef.current = stopTimers;
      return stopTimers;
    },
    [isPaymentFormPending, paymentFormLoad.attempt, failPaymentFormLoad]
  );

  useEffect(
    function reloadACardFormThatFailedBeforeItsSetupIntentArrived() {
      setPaymentFormLoad(load => (load.status === "failed" && load.failure !== "script_blocked" ? restartPaymentFormLoad(load) : load));
    },
    [setupIntent?.clientSecret]
  );

  const retrySetupIntent = useCallback(() => {
    setPaymentFormLoad(restartPaymentFormLoad);
    createSetupIntent();
  }, [createSetupIntent]);

  const trackPaymentTypeSelected = useCallback(
    (type: string) => {
      const normalizedType = toPaymentMethodType(type);
      if (lastPaymentTypeRef.current === normalizedType) {
        return;
      }
      lastPaymentTypeRef.current = normalizedType;
      analyticsService.track("add_credits_payment_method_selected", { category: "billing", type: normalizedType });
    },
    [analyticsService]
  );

  return (
    <>
      <d.FirstPurchaseBonusAlert amount={amount} />

      <form className="space-y-6" onSubmit={submit}>
        {earlier.earlierPayment && !isBusy && !isEarlierPaymentUncheckable && <EarlierPaymentNotice {...earlier.earlierPayment} />}

        {isEarlierPaymentUncheckable && !isBusy && (
          <Alert variant="destructive">
            <AlertDescription>
              We couldn&apos;t load your organization, so we can&apos;t check your last payment. Reload the page before you pay again.
            </AlertDescription>
          </Alert>
        )}

        <fieldset disabled={isBusy} className="space-y-6">
          <d.AddCreditsAmountFields
            value={amountInput}
            onChange={setAmountInput}
            minAmount={topUpMinAmountUsd}
            isSmallestTopUpStated={isSmallestTopUpStated}
            error={amountError}
            onAmountCommit={trackAmountSelected}
            deploymentDailyCostUsd={deploymentDailyCostUsd}
          />

          <d.AddCreditsWalletButton
            amount={amount}
            disabled={isBusy || isPaused || isAwaitingPayer || amount < topUpMinAmountUsd || isLoadingMethods || !!pendingWallet}
            onSubmit={purchase}
            onOpenChange={setIsWalletOpen}
            onAvailabilityChange={setIsWalletAvailable}
          />

          {pendingWallet && !isBusy && earlier.earlierPayment?.amount !== amount && (
            <p className="text-sm text-muted-foreground">
              Your wallet payment is awaiting confirmation. Retry the saved wallet below to check it without starting another charge.
            </p>
          )}

          {isMethodsError && (
            <Alert variant="destructive">
              <AlertDescription>We couldn&apos;t load your saved payment methods. You can still pay with a new card.</AlertDescription>
            </Alert>
          )}

          {isLoadingMethods ? (
            <d.Skeleton className="h-10 w-full" />
          ) : (
            (!!paymentMethods?.length || !!walletMethod) && (
              <div className="space-y-2">
                <d.Label htmlFor="add-credits-payment-method">Payment method</d.Label>
                <d.Select value={selectedMethodId ?? ""} onValueChange={changeSelectedMethod} disabled={isBusy}>
                  <d.SelectTrigger id="add-credits-payment-method">
                    <d.SelectValue placeholder="Select a payment method" />
                  </d.SelectTrigger>
                  <d.SelectContent>
                    {paymentMethods?.map(method => {
                      const isRefused = refusals.isRefusedRepeatedly(method.id);
                      return (
                        <d.SelectItem key={method.id} value={method.id} disabled={isRefused}>
                          {d.getPaymentMethodDisplay(method).label}
                          {isRefused && " (refused by your bank)"}
                        </d.SelectItem>
                      );
                    })}
                    {walletMethod && !paymentMethods?.some(method => method.id === walletMethod.paymentMethodId) && (
                      <d.SelectItem value={walletMethod.paymentMethodId}>
                        {walletMethod.type === "apple_pay" ? "Apple Pay" : walletMethod.type === "google_pay" ? "Google Pay" : "Wallet"}
                      </d.SelectItem>
                    )}
                    <d.SelectItem value={NEW_CARD}>Add new payment method</d.SelectItem>
                  </d.SelectContent>
                </d.Select>
              </div>
            )
          )}

          {isNewCard && setupIntentStatus === "error" && !hasPaymentFormFailed && (
            <Alert variant="destructive">
              <AlertDescription>We couldn&apos;t load the payment form. Please try again.</AlertDescription>
              <Button type="button" variant="outline" onClick={retrySetupIntent} className="mt-2">
                Retry
              </Button>
            </Alert>
          )}

          {isPaymentFormBlocked && (
            <Alert variant="destructive">
              <AlertDescription>
                Your browser or an extension is blocking the card form. Allow Stripe on this site and reload the page, or try another browser.
              </AlertDescription>
            </Alert>
          )}

          {hasPaymentFormFailed && !isPaymentFormBlocked && (
            <Alert variant="destructive">
              <AlertDescription>The card form didn&apos;t load</AlertDescription>
              <Button type="button" variant="outline" onClick={leadWithNewPaymentMethod} className="mt-2">
                Retry
              </Button>
            </Alert>
          )}

          {isPaymentFormStalled && (
            <Alert variant="destructive">
              <AlertDescription>
                {isWalletAvailable
                  ? "The card form didn't load. You can pay with express checkout above, or retry."
                  : "The card form didn't load. Check your connection and retry, or try another browser."}
              </AlertDescription>
              <Button type="button" variant="outline" onClick={leadWithNewPaymentMethod} className="mt-2">
                Retry
              </Button>
            </Alert>
          )}

          {isPaymentFormSlow && (
            <Alert variant="warning">
              <AlertDescription>
                {isWalletAvailable
                  ? "The card form is taking longer than usual. You can pay with express checkout above, keep waiting for it below, or retry."
                  : "The card form is taking longer than usual. You can keep waiting for it below, or retry."}
              </AlertDescription>
              <Button type="button" variant="outline" onClick={leadWithNewPaymentMethod} className="mt-2">
                Retry
              </Button>
            </Alert>
          )}

          {isNewCard && !hasPaymentFormFailed && !isCardFormWithheld && (
            <d.AddCreditsNewPaymentMethodFields
              key={paymentFormLoad.attempt}
              ref={paymentMethodRef}
              clientSecret={setupIntent?.clientSecret}
              isLoading={isSetupLoading}
              disabled={isBusy || !!confirmedNewCardRef.current}
              onPaymentTypeChange={trackPaymentTypeSelected}
              onReady={markPaymentFormReady}
              onLoadFailed={failPaymentFormLoad}
            />
          )}

          {isNewCard && confirmedNewCardRef.current && !isBusy && (
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">
                Your payment method is saved for this purchase. You can retry with it or use a different payment method.
              </p>
              <Button type="button" variant="outline" onClick={() => changeSelectedMethod(NEW_CARD)}>
                Use a different payment method
              </Button>
            </div>
          )}

          {error && (
            <Alert variant="destructive">
              <AlertDescription>
                <span className="block font-medium">{error}</span>
                {errorAction && <span className="mt-1 block text-sm">{errorAction}</span>}
              </AlertDescription>
              {isSecurityCodeRefused && !isNewCard && (
                <Button type="button" variant="outline" onClick={() => changeSelectedMethod(NEW_CARD)} className="mt-2">
                  Enter the card again
                </Button>
              )}
            </Alert>
          )}

          {refusals.pausedUntil !== null && (
            <Alert variant="destructive">
              <AlertDescription>{describePause(refusals.pausedUntil)}</AlertDescription>
            </Alert>
          )}

          <LoadingButton type="submit" className="w-full" loading={isProcessing} disabled={!canPayOnceAmountIsChosen || amount < topUpMinAmountUsd}>
            {isPaymentFormPending ? "Loading card form…" : canPayOnceAmountIsChosen && amount <= 0 ? "Choose an amount to continue" : "Purchase Credits"}
          </LoadingButton>
        </fieldset>

        {waitingOn && isWaitingLong && <SlowPaymentNotice stage={waitingOn} onStopWaiting={stopWaiting} />}
      </form>

      {threeDSecure.threeDSData?.clientSecret && (
        <d.ThreeDSecurePopup
          isOpen={threeDSecure.isOpen}
          onSuccess={threeDSecure.handle3DSSuccess}
          onError={threeDSecure.handle3DSError}
          clientSecret={threeDSecure.threeDSData.clientSecret}
          paymentIntentId={threeDSecure.threeDSData.paymentIntentId}
          paymentMethodId={threeDSecure.threeDSData.paymentMethodId}
          title="Payment Authentication"
          description="Your bank requires additional verification for this payment."
          successMessage="Payment authenticated successfully!"
          errorMessage="Please try again or use a different payment method."
        />
      )}
    </>
  );
}

function restartPaymentFormLoad({ attempt, failedLoads }: PaymentFormLoad): PaymentFormLoad {
  return { attempt: attempt + 1, status: "loading", failedLoads };
}

function isBankRefusal(failure: PaymentMethodSetupFailure): boolean {
  return failure.errorCode === BANK_REFUSAL_CODE;
}

/** The payment element pins a decline onto the card field, so paying again with the same card fails as a form error carrying that decline's code instead of reaching the bank. */
function repeatsRefusal(failure: PaymentMethodSetupFailure, lastRefusal: PaymentMethodSetupFailure | null): boolean {
  if (!lastRefusal || failure.errorType !== VALIDATION_ERROR_TYPE || !failure.errorCode) return false;
  return failure.errorCode === lastRefusal.declineCode || failure.errorCode === lastRefusal.errorCode;
}

/** Only the card or its 3D Secure check refused; an incomplete form, a rate limit or a stale setup is not the payment method's fault. */
function isRefusedByStripe(failure: PaymentMethodSetupFailure): boolean {
  return failure.errorType === CARD_ERROR_TYPE || failure.errorCode === SETUP_AUTHENTICATION_FAILURE_CODE;
}

function describePause(pausedUntil: number): string {
  const minutes = Math.max(1, Math.ceil((pausedUntil - Date.now()) / MS_PER_MINUTE));
  return `Too many payments were refused in a short time. You can try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
}

function toPaymentFailureDetails(error: unknown): PaymentFailureDetails {
  const { response } = (error ?? {}) as { response?: { status?: number; data?: { code?: string } } };
  return { errorCode: response?.data?.code, httpStatus: response?.status };
}

/** A server error can come from a gateway that gave up while the API was still charging, so only a refused request counts as answered. */
function isAnsweredByTheApi({ httpStatus }: PaymentFailureDetails): boolean {
  return !!httpStatus && httpStatus >= 400 && httpStatus < 500;
}

/** Maps a Stripe payment-method type (`card`, `us_bank_account`, …) to the coarse label reported to analytics. */
function toPaymentMethodType(rawType: string): string {
  if (rawType === "card") return "card";
  if (rawType.includes("bank")) return "bank";
  return rawType;
}
