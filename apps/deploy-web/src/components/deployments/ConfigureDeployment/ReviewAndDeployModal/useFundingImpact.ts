"use client";
import { useAccountBalanceOverview } from "@src/components/billing-usage/AccountBalanceOverview/useAccountBalanceOverview";
import { AUTO_RELOAD_AMOUNT_MIN_USD, DEFAULT_AUTO_RELOAD_AMOUNT } from "@src/components/billing-usage/AutoRechargeSettingsPopup/AutoRechargeSettingsPopup";
import { useServices } from "@src/context/ServicesProvider";
import { useWallet } from "@src/context/WalletProvider";
import { usePricing } from "@src/hooks/usePricing/usePricing";
import { useDeploymentFundingConfigQuery, useWalletSettingsQuery } from "@src/queries";
import { useDefaultPaymentMethodQuery } from "@src/queries/usePaymentQueries";
import { API_BLOCKS_PER_HOUR } from "@src/utils/deploymentUtils";
import { capitalizeFirstLetter } from "@src/utils/stringUtils";
import type { ReviewRow } from "./useReviewRows";

export const DEPENDENCIES = {
  useAccountBalanceOverview,
  usePricing,
  useWalletSettingsQuery,
  useDefaultPaymentMethodQuery,
  useWallet,
  useServices,
  useDeploymentFundingConfigQuery
};

const HOURS_PER_DAY = 24;

/** A gap smaller than this shows as $0.00, which is no reason to call a deployment uncovered. */
const MIN_SHOWN_SHORTFALL_USD = 0.01;

export type FundingImpactState = "funded" | "crosses-threshold" | "trial" | "no-payment-method" | "not-enough-available";

export type FundingImpact =
  | { kind: "hidden" }
  | { kind: "loading" }
  | { kind: "unavailable" }
  | {
      kind: "visible";
      state: FundingImpactState;
      escrowUsd: number;
      dailyCostUsd: number;
      availableNowUsd: number;
      /** Null when the remaining escrow exceeds what is available, where an "available after" figure would be a lie. */
      availableAfterUsd: number | null;
      thresholdUsd: number | null;
      chargeUsd: number;
      cardLabel: string | null;
      trialDurationHours: number;
      /** Set only for a trial that ends on its own clock and whose credit runs out first. */
      trialShortfall: TrialShortfall | null;
    };

export type TrialShortfall = {
  overUsd: number;
  requiredUsd: number;
  coveredUsd: number;
  neededHours: number;
  coveredHours: number;
};

type Input = {
  rows: ReviewRow[];
  runtimeLimitHours: number | undefined;
  dependencies?: typeof DEPENDENCIES;
};

/**
 * Estimates what confirming the reviewed deployment does to the account's money: automatic funding
 * escrows the target runway's worth of the reviewed bid prices (bounded by the runtime limit), floored
 * at the bootstrap deposit the deployment already holds from creation. Since that bootstrap already left
 * the available balance, only the difference up to the escrow is drawn at confirm time.
 *
 * A trial with no automatic purchase armed is closed after the trial duration, so its credit only has to
 * cover those hours; funding takes whatever more of the target runway the balance still holds.
 */
export function useFundingImpact({ rows, runtimeLimitHours, dependencies: d = DEPENDENCIES }: Input): FundingImpact {
  const overview = d.useAccountBalanceOverview();
  const { udenomToUsd } = d.usePricing();
  const { data: walletSettings } = d.useWalletSettingsQuery();
  const defaultPaymentMethod = d.useDefaultPaymentMethodQuery();
  const { isTrialing } = d.useWallet();
  const { publicConfig } = d.useServices();
  const fundingConfig = d.useDeploymentFundingConfigQuery();

  const pricedRows = rows.filter((row): row is ReviewRow & { price: { amount: string; denom: string } } => !!row.price);

  if (pricedRows.length === 0) return { kind: "hidden" };
  if (overview.isError || fundingConfig.isError || defaultPaymentMethod.isError) return { kind: "unavailable" };
  if (overview.isLoading || !fundingConfig.data || defaultPaymentMethod.isLoading) return { kind: "loading" };

  const { targetRunwayHours, defaultDepositUsd } = fundingConfig.data;
  const perBlockUdenom = pricedRows.reduce((sum, row) => sum + Number(row.price.amount), 0);
  const hourlyCostUsd = udenomToUsd(perBlockUdenom * API_BLOCKS_PER_HOUR, pricedRows[0].price.denom);
  const fundedHours = runtimeLimitHours === undefined ? targetRunwayHours : Math.min(targetRunwayHours, runtimeLimitHours);
  const escrowFor = (hours: number) => Math.max(defaultDepositUsd, hourlyCostUsd * hours);
  const runwayEscrowUsd = escrowFor(fundedHours);

  const availableNowUsd = overview.available;
  const thresholdUsd = overview.autoReloadThreshold;
  const hasPaymentMethod = !!defaultPaymentMethod.data;
  const card = defaultPaymentMethod.data?.card;

  const buysCreditsAutomatically = hasPaymentMethod && overview.autoReloadEnabled;
  const endsWithTheTrial = isTrialing && !buysCreditsAutomatically;
  const trialDurationHours = publicConfig.NEXT_PUBLIC_TRIAL_DEPLOYMENTS_DURATION_HOURS;
  const neededHours = endsWithTheTrial ? Math.min(fundedHours, trialDurationHours) : fundedHours;
  const requiredEscrowUsd = escrowFor(neededHours);
  /** The bootstrap deposit was drawn at creation and already sits in escrow, so confirming only draws the rest. */
  const coverableEscrowUsd = availableNowUsd + defaultDepositUsd;
  const overUsd = requiredEscrowUsd - coverableEscrowUsd;
  const isCovered = endsWithTheTrial ? overUsd < MIN_SHOWN_SHORTFALL_USD : availableNowUsd >= requiredEscrowUsd - defaultDepositUsd;
  const escrowUsd = Math.max(requiredEscrowUsd, Math.min(runwayEscrowUsd, coverableEscrowUsd));
  const availableAfterUsd = isCovered ? Math.max(0, availableNowUsd - (escrowUsd - defaultDepositUsd)) : null;

  return {
    kind: "visible",
    state: resolveState({ availableAfterUsd, thresholdUsd, hasPaymentMethod, isTrialing }),
    escrowUsd,
    dailyCostUsd: hourlyCostUsd * HOURS_PER_DAY,
    availableNowUsd,
    availableAfterUsd,
    thresholdUsd,
    chargeUsd: Math.max(walletSettings?.autoReloadAmount ?? DEFAULT_AUTO_RELOAD_AMOUNT, AUTO_RELOAD_AMOUNT_MIN_USD),
    cardLabel: card ? `${capitalizeFirstLetter(card.brand || "card")} **** ${card.last4 || ""}`.trim() : null,
    trialDurationHours,
    trialShortfall:
      endsWithTheTrial && !isCovered
        ? { overUsd, requiredUsd: requiredEscrowUsd, coveredUsd: coverableEscrowUsd, neededHours, coveredHours: coverableEscrowUsd / hourlyCostUsd }
        : null
  };
}

/**
 * First match wins: a balance that cannot cover the escrow outranks everything, then a charge that is
 * really coming (auto top-up ignores the trial flag, so a trialing card gets charged like any other), then
 * the trial, so a trialing account is never told its card is missing, then the genuinely missing card.
 */
function resolveState(input: {
  availableAfterUsd: number | null;
  thresholdUsd: number | null;
  hasPaymentMethod: boolean;
  isTrialing: boolean;
}): FundingImpactState {
  if (input.availableAfterUsd === null) return "not-enough-available";
  if (input.hasPaymentMethod && input.thresholdUsd !== null && input.availableAfterUsd <= input.thresholdUsd) return "crosses-threshold";
  if (input.isTrialing) return "trial";
  if (!input.hasPaymentMethod) return "no-payment-method";
  return "funded";
}
