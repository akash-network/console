import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { AccountBalanceOverview } from "@src/components/billing-usage/AccountBalanceOverview/useAccountBalanceOverview";
import type { DEPENDENCIES } from "./useFundingImpact";
import { useFundingImpact } from "./useFundingImpact";
import type { ReviewRow } from "./useReviewRows";

import { renderHook } from "@testing-library/react";

describe(useFundingImpact.name, () => {
  it("hides when no row is priced", () => {
    const { result } = setup({ rows: [mock<ReviewRow>({ price: undefined })] });
    expect(result.current).toEqual({ kind: "hidden" });
  });

  it("reports loading while the balance overview is loading", () => {
    const { result } = setup({ overview: { isLoading: true } });
    expect(result.current).toEqual({ kind: "loading" });
  });

  it("reports loading while the funding config has not loaded", () => {
    const { result } = setup({ fundingConfig: undefined });
    expect(result.current).toEqual({ kind: "loading" });
  });

  it("reports loading while the default payment method is loading", () => {
    const { result } = setup({ isPaymentMethodLoading: true });
    expect(result.current).toEqual({ kind: "loading" });
  });

  it("reports the balance as unavailable when the overview errors", () => {
    const { result } = setup({ overview: { isError: true } });
    expect(result.current).toEqual({ kind: "unavailable" });
  });

  it("reports the balance as unavailable when the funding config errors", () => {
    const { result } = setup({ isFundingConfigError: true });
    expect(result.current).toEqual({ kind: "unavailable" });
  });

  it("reports the balance as unavailable when the default payment method errors", () => {
    const { result } = setup({ isPaymentMethodError: true });
    expect(result.current).toEqual({ kind: "unavailable" });
  });

  it("escrows the target runway's worth of the priced rows, drawing only what the bootstrap deposit left", () => {
    const { result } = setup({ overview: { available: 200 } });

    expect(result.current).toMatchObject({
      kind: "visible",
      state: "funded",
      escrowUsd: 144,
      availableNowUsd: 200,
      availableAfterUsd: 56.5
    });
  });

  it("prices a day of the reviewed deployment from its bids, whatever the runtime limit", () => {
    const { result } = setup({ rows: [pricedRow("0.005"), pricedRow("0.0025")], runtimeLimitHours: 2 });

    expect(result.current).toMatchObject({ dailyCostUsd: 108 });
  });

  it("floors the escrow at the bootstrap deposit for a deployment cheaper than the target runway", () => {
    const { result } = setup({ rows: [pricedRow("0.00001")] });

    expect(result.current).toMatchObject({ state: "funded", escrowUsd: 0.5, availableAfterUsd: 200 });
  });

  it("sums every priced row into the escrow", () => {
    const { result } = setup({ rows: [pricedRow("0.005"), pricedRow("0.005"), mock<ReviewRow>({ price: undefined })] });
    expect(result.current).toMatchObject({ escrowUsd: 288 });
  });

  it("bounds the escrow by a runtime limit shorter than the target runway", () => {
    const { result } = setup({ runtimeLimitHours: 12 });
    expect(result.current).toMatchObject({ escrowUsd: 36 });
  });

  it("keeps the target runway when the runtime limit exceeds it", () => {
    const { result } = setup({ runtimeLimitHours: 96 });
    expect(result.current).toMatchObject({ escrowUsd: 144 });
  });

  it("crosses the threshold when available after escrowing lands exactly on it", () => {
    const { result } = setup({ overview: { available: 200, autoReloadThreshold: 56.5 } });
    expect(result.current).toMatchObject({ state: "crosses-threshold", thresholdUsd: 56.5 });
  });

  it("stays funded when available after escrowing is above the threshold", () => {
    const { result } = setup({ overview: { available: 200, autoReloadThreshold: 56 } });
    expect(result.current).toMatchObject({ state: "funded" });
  });

  it("stays funded without a threshold when no threshold rule applies", () => {
    const { result } = setup({ overview: { available: 200, autoReloadThreshold: null } });
    expect(result.current).toMatchObject({ state: "funded", thresholdUsd: null });
  });

  it("reports not enough available when the escrow exceeds the balance", () => {
    const { result } = setup({ overview: { available: 100 } });
    expect(result.current).toMatchObject({ state: "not-enough-available", escrowUsd: 144, availableNowUsd: 100, availableAfterUsd: null });
  });

  it("ranks not enough available above the missing payment method", () => {
    const { result } = setup({ overview: { available: 100 }, paymentMethod: null });
    expect(result.current).toMatchObject({ state: "not-enough-available" });
  });

  it("reports the trial rather than a missing payment method for a trialing account", () => {
    const { result } = setup({ isTrialing: true, paymentMethod: null });
    expect(result.current).toMatchObject({ state: "trial" });
  });

  it("keeps the charge warning for a trialing account whose card would be charged", () => {
    const { result } = setup({ isTrialing: true, overview: { available: 200, autoReloadThreshold: 56.5 } });
    expect(result.current).toMatchObject({ state: "crosses-threshold" });
  });

  it("ranks not enough available above the trial", () => {
    const { result } = setup({ isTrialing: true, overview: { available: 50 } });
    expect(result.current).toMatchObject({ state: "not-enough-available" });
  });

  it("needs a trial credit to cover only the hours before the trial deployment closes", () => {
    const { result } = setup({ isTrialing: true, overview: { available: 100 } });
    expect(result.current).toMatchObject({ state: "trial", escrowUsd: 100.5, availableAfterUsd: 0, trialShortfall: null });
  });

  it("escrows the whole target runway for a trial with credit to spare", () => {
    const { result } = setup({ isTrialing: true, overview: { available: 200 } });
    expect(result.current).toMatchObject({ state: "trial", escrowUsd: 144, availableAfterUsd: 56.5, trialShortfall: null });
  });

  it("says how far a trial credit falls short and how long it lasts", () => {
    const { result } = setup({ isTrialing: true, overview: { available: 50 } });

    expect(result.current).toMatchObject({
      state: "not-enough-available",
      escrowUsd: 72,
      availableAfterUsd: null,
      trialShortfall: { overUsd: 21.5, requiredUsd: 72, coveredUsd: 50.5, neededHours: 24 }
    });
    expect(result.current).toHaveProperty("trialShortfall.coveredHours", 50.5 / 3);
  });

  it("measures a trial shortfall over the configured trial deployment duration", () => {
    const { result } = setup({ isTrialing: true, trialDurationHours: 20, overview: { available: 50 } });
    expect(result.current).toMatchObject({ trialShortfall: { requiredUsd: 60, neededHours: 20 } });
  });

  it("covers a trial deployment whose runtime limit ends before the trial does", () => {
    const { result } = setup({ isTrialing: true, runtimeLimitHours: 12, overview: { available: 50 } });
    expect(result.current).toMatchObject({ state: "trial", escrowUsd: 36, trialShortfall: null });
  });

  it("treats a trial credit short by less than a cent as covering the deployment", () => {
    const { result } = setup({ isTrialing: true, overview: { available: 71.495 } });
    expect(result.current).toMatchObject({ state: "trial", escrowUsd: 72, availableAfterUsd: 0, trialShortfall: null });
  });

  it("counts a trial credit short by a cent or more as not covering the deployment", () => {
    const { result } = setup({ isTrialing: true, overview: { available: 71.48 } });
    expect(result.current).toMatchObject({ state: "not-enough-available" });
  });

  it("keeps the target runway for a trial account that buys credits automatically", () => {
    const { result } = setup({ isTrialing: true, overview: { available: 100, autoReloadThreshold: 10 } });
    expect(result.current).toMatchObject({ state: "not-enough-available", escrowUsd: 144, trialShortfall: null });
  });

  it.each([50, 100])("keeps the target runway for a trial account that recharges on predicted spend with %d available", available => {
    const { result } = setup({ isTrialing: true, overview: { available, autoReloadEnabled: true, autoReloadThreshold: null } });
    expect(result.current).toMatchObject({ state: "not-enough-available", escrowUsd: 144, trialShortfall: null });
  });

  it("ends a trial account that recharges on predicted spend but has no card at the trial close", () => {
    const { result } = setup({
      isTrialing: true,
      paymentMethod: null,
      overview: { available: 100, autoReloadEnabled: true, autoReloadThreshold: null }
    });
    expect(result.current).toMatchObject({ state: "trial", escrowUsd: 100.5, trialShortfall: null });
  });

  it("ends a trial account with a threshold but no card at the trial close", () => {
    const { result } = setup({ isTrialing: true, paymentMethod: null, overview: { available: 100, autoReloadThreshold: 10 } });
    expect(result.current).toMatchObject({ state: "trial", escrowUsd: 100.5, trialShortfall: null });
  });

  it("covers a paying account whose balance is exactly what confirming draws", () => {
    const { result } = setup({ overview: { available: 143.5 } });
    expect(result.current).toMatchObject({ state: "funded", escrowUsd: 144, availableAfterUsd: 0 });
  });

  it("never reports a trial shortfall to a paying account", () => {
    const { result } = setup({ overview: { available: 50 } });
    expect(result.current).toMatchObject({ state: "not-enough-available", escrowUsd: 144, trialShortfall: null });
  });

  it("reports the trial for a trialing account with a card below the threshold rule", () => {
    const { result } = setup({ isTrialing: true, overview: { available: 200, autoReloadThreshold: null } });
    expect(result.current).toMatchObject({ state: "trial" });
  });

  it("quotes the configured trial deployment duration", () => {
    const { result } = setup({ trialDurationHours: 12 });
    expect(result.current).toMatchObject({ trialDurationHours: 12 });
  });

  it("never claims a charge without a payment method, even when the threshold would be crossed", () => {
    const { result } = setup({ overview: { available: 200, autoReloadThreshold: 56 }, paymentMethod: null });
    expect(result.current).toMatchObject({ state: "no-payment-method" });
  });

  it("quotes the configured auto top-up amount as the charge", () => {
    const { result } = setup({ walletSettings: { autoReloadAmount: 250 } });
    expect(result.current).toMatchObject({ chargeUsd: 250 });
  });

  it("floors the charge at the minimum auto top-up amount", () => {
    const { result } = setup({ walletSettings: { autoReloadAmount: 10 } });
    expect(result.current).toMatchObject({ chargeUsd: 25 });
  });

  it("falls back to the default auto top-up amount without wallet settings", () => {
    const { result } = setup({ walletSettings: null });
    expect(result.current).toMatchObject({ chargeUsd: 100 });
  });

  it("labels the default card by brand and last digits", () => {
    const { result } = setup({ paymentMethod: { card: { brand: "visa", last4: "4242" } } });
    expect(result.current).toMatchObject({ cardLabel: "Visa **** 4242" });
  });

  it("leaves the card label empty when the payment method has no card", () => {
    const { result } = setup({ paymentMethod: { card: null } });
    expect(result.current).toMatchObject({ cardLabel: null });
  });

  function setup(input: {
    rows?: ReviewRow[];
    runtimeLimitHours?: number;
    overview?: Partial<AccountBalanceOverview>;
    fundingConfig?: { targetRunwayHours: number; balanceHeadroomUsd: number; defaultDepositUsd: number };
    isFundingConfigError?: boolean;
    walletSettings?: { autoReloadAmount?: number } | null;
    paymentMethod?: { card?: { brand: string | null; last4: string | null } | null } | null;
    isPaymentMethodLoading?: boolean;
    isPaymentMethodError?: boolean;
    isTrialing?: boolean;
    trialDurationHours?: number;
  }) {
    type Dependencies = typeof DEPENDENCIES;
    const overview = Object.assign(mock<AccountBalanceOverview>(), {
      available: 200,
      autoReloadEnabled: typeof input.overview?.autoReloadThreshold === "number",
      autoReloadThreshold: null,
      isLoading: false,
      isError: false,
      ...input.overview
    });
    const fundingConfig = Object.assign(mock<ReturnType<Dependencies["useDeploymentFundingConfigQuery"]>>(), {
      data: "fundingConfig" in input ? input.fundingConfig : { targetRunwayHours: 48, balanceHeadroomUsd: 5, defaultDepositUsd: 0.5 },
      isError: input.isFundingConfigError ?? false
    });
    const walletSettings = Object.assign(mock<ReturnType<Dependencies["useWalletSettingsQuery"]>>(), {
      data: input.walletSettings === undefined ? { autoReloadAmount: 100 } : input.walletSettings
    });
    const paymentMethod = Object.assign(mock<ReturnType<Dependencies["useDefaultPaymentMethodQuery"]>>(), {
      data: input.paymentMethod === undefined ? { card: { brand: "visa", last4: "4242" } } : input.paymentMethod,
      isLoading: input.isPaymentMethodLoading ?? false,
      isError: input.isPaymentMethodError ?? false
    });

    const dependencies = {
      useAccountBalanceOverview: () => overview,
      usePricing: () => Object.assign(mock<ReturnType<Dependencies["usePricing"]>>(), { udenomToUsd: (amount: number) => amount }),
      useWalletSettingsQuery: () => walletSettings,
      useDefaultPaymentMethodQuery: () => paymentMethod,
      useWallet: () => Object.assign(mock<ReturnType<Dependencies["useWallet"]>>(), { isTrialing: input.isTrialing ?? false }),
      useServices: () =>
        Object.assign(mock<ReturnType<Dependencies["useServices"]>>(), {
          publicConfig: { NEXT_PUBLIC_TRIAL_DEPLOYMENTS_DURATION_HOURS: input.trialDurationHours ?? 24 }
        }),
      useDeploymentFundingConfigQuery: () => fundingConfig
    } as unknown as Dependencies;

    return renderHook(() =>
      useFundingImpact({
        rows: input.rows ?? [pricedRow("0.005")],
        runtimeLimitHours: input.runtimeLimitHours,
        dependencies
      })
    );
  }

  function pricedRow(perBlockAmount: string): ReviewRow {
    return mock<ReviewRow>({ price: { amount: perBlockAmount, denom: "uakt" } });
  }
});
