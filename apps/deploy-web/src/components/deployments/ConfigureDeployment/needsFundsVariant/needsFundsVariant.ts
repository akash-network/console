import { type DepositShortfall, formatUsd } from "../depositShortfall/depositShortfall";

export type NeedsFundsVariant =
  | { name: "trial_unavailable" }
  | { name: "trial_credit_held"; heldAmountUsd: number }
  | { name: "trial_credit_used_up" }
  | { name: "trial_credit_below_minimum"; availableAmountUsd: number; minimumDepositUsd: number }
  | { name: "not_enough_balance" };

type VariantInput = {
  isTrialing: boolean;
  isTrialUnavailable?: boolean;
  availableAmountUsd?: number;
  minimumDepositUsd?: number;
  heldTrialCreditUsd?: number;
};

export function needsFundsVariantOf({
  isTrialing,
  isTrialUnavailable,
  availableAmountUsd,
  minimumDepositUsd,
  heldTrialCreditUsd
}: VariantInput): NeedsFundsVariant {
  if (isTrialUnavailable && !hasCredit(availableAmountUsd)) return { name: "trial_unavailable" };
  if (!isTrialing || availableAmountUsd === undefined) return { name: "not_enough_balance" };

  const isUsedUp = displaysAsNoCredit(availableAmountUsd);
  const isBelowMinimum = minimumDepositUsd !== undefined && availableAmountUsd < minimumDepositUsd;
  if (heldTrialCreditUsd && (isUsedUp || isBelowMinimum)) return { name: "trial_credit_held", heldAmountUsd: heldTrialCreditUsd };
  if (isUsedUp) return { name: "trial_credit_used_up" };
  if (isBelowMinimum) {
    return { name: "trial_credit_below_minimum", availableAmountUsd, minimumDepositUsd };
  }
  return { name: "not_enough_balance" };
}

type FundsRefusal = { shortfall?: DepositShortfall; isTrialUnavailable?: true };

type DeployFunds = { isTrialing: boolean; deployBalanceUsd?: number; minimumDepositUsd?: number; heldTrialCreditUsd?: number };

export function needsFundsVariantOfRefusal(
  { shortfall, isTrialUnavailable }: FundsRefusal,
  { isTrialing, deployBalanceUsd, minimumDepositUsd, heldTrialCreditUsd }: DeployFunds
): NeedsFundsVariant {
  return needsFundsVariantOf({
    isTrialing,
    isTrialUnavailable,
    availableAmountUsd: shortfall?.availableAmountUsd ?? deployBalanceUsd,
    minimumDepositUsd,
    heldTrialCreditUsd
  });
}

export function shortfallPropertiesOf({ shortfall }: FundsRefusal) {
  return shortfall ? { requiredAmountUsd: shortfall.requiredAmountUsd, availableAmountUsd: shortfall.availableAmountUsd } : {};
}

function hasCredit(amountUsd: number | undefined): boolean {
  return amountUsd !== undefined && !displaysAsNoCredit(amountUsd);
}

export function displaysAsNoCredit(amountUsd: number): boolean {
  return formatUsd(Math.max(amountUsd, 0)) === formatUsd(0);
}

/** Only a refusal that reported its amounts can tell when the balance has grown enough, so one without them never offers a retry. */
export function canRetryRefusedDeploy({ shortfall, balanceUsd }: { shortfall?: DepositShortfall; balanceUsd?: number }): boolean {
  return !!shortfall && balanceUsd !== undefined && balanceUsd >= shortfall.requiredAmountUsd;
}

type RefusedDeployFunds = { variant: NeedsFundsVariant; shortfall?: DepositShortfall; balanceUsd?: number };

/** No configuration fits a trial credit under the deployment minimum, so asking again is refused again until the balance grows. */
export function isHeldForTrialCredit({ variant, shortfall, balanceUsd }: RefusedDeployFunds): boolean {
  return variant.name !== "not_enough_balance" && !canRetryRefusedDeploy({ shortfall, balanceUsd });
}
