import { describe, expect, it } from "vitest";

import { canRetryRefusedDeploy, isHeldForTrialCredit, needsFundsVariantOf, needsFundsVariantOfRefusal, shortfallPropertiesOf } from "./needsFundsVariant";

describe(needsFundsVariantOf.name, () => {
  it("says the free trial credit is used up when a trial has nothing left", () => {
    expect(needsFundsVariantOf({ isTrialing: true, availableAmountUsd: 0, minimumDepositUsd: 0.5 })).toEqual({ name: "trial_credit_used_up" });
  });

  it("says the free trial credit is used up even before the minimum deposit is known", () => {
    expect(needsFundsVariantOf({ isTrialing: true, availableAmountUsd: 0 })).toEqual({ name: "trial_credit_used_up" });
  });

  it.each([0.004, -0.01])("says the free trial credit is used up when a trial holds %s, which displays as nothing", availableAmountUsd => {
    expect(needsFundsVariantOf({ isTrialing: true, availableAmountUsd, minimumDepositUsd: 0.5 })).toEqual({ name: "trial_credit_used_up" });
  });

  it("says the free trial credit is below the minimum when a trial has a single cent left", () => {
    expect(needsFundsVariantOf({ isTrialing: true, availableAmountUsd: 0.01, minimumDepositUsd: 0.5 })).toEqual({
      name: "trial_credit_below_minimum",
      availableAmountUsd: 0.01,
      minimumDepositUsd: 0.5
    });
  });

  it("says the free trial credit is below the minimum when a trial has a few cents left", () => {
    expect(needsFundsVariantOf({ isTrialing: true, availableAmountUsd: 0.43, minimumDepositUsd: 0.5 })).toEqual({
      name: "trial_credit_below_minimum",
      availableAmountUsd: 0.43,
      minimumDepositUsd: 0.5
    });
  });

  it.each([0, 0.43])("says the free trial credit is held when a trial with %s left has open deployments holding some", availableAmountUsd => {
    expect(needsFundsVariantOf({ isTrialing: true, availableAmountUsd, minimumDepositUsd: 0.5, heldTrialCreditUsd: 0.98 })).toEqual({
      name: "trial_credit_held",
      heldAmountUsd: 0.98
    });
  });

  it("says the balance falls short when a trial covers the minimum deposit beside what its deployments hold", () => {
    expect(needsFundsVariantOf({ isTrialing: true, availableAmountUsd: 0.5, minimumDepositUsd: 0.5, heldTrialCreditUsd: 0.5 })).toEqual({
      name: "not_enough_balance"
    });
  });

  it("says the balance falls short when a trial already covers the minimum deposit", () => {
    expect(needsFundsVariantOf({ isTrialing: true, availableAmountUsd: 0.5, minimumDepositUsd: 0.5 })).toEqual({ name: "not_enough_balance" });
  });

  it("says the balance falls short when the minimum deposit of a trial with credit left is unknown", () => {
    expect(needsFundsVariantOf({ isTrialing: true, availableAmountUsd: 0.43 })).toEqual({ name: "not_enough_balance" });
  });

  it("says the balance falls short when the balance of a trial is unknown", () => {
    expect(needsFundsVariantOf({ isTrialing: true, minimumDepositUsd: 0.5 })).toEqual({ name: "not_enough_balance" });
  });

  it("says no free trial is available when the refusal says so, whatever the trial wallet holds", () => {
    expect(needsFundsVariantOf({ isTrialing: true, isTrialUnavailable: true, availableAmountUsd: 0, minimumDepositUsd: 0.5 })).toEqual({
      name: "trial_unavailable"
    });
  });

  it("says no free trial is available while the balance of the refused account is unknown", () => {
    expect(needsFundsVariantOf({ isTrialing: true, isTrialUnavailable: true })).toEqual({ name: "trial_unavailable" });
  });

  it("says the balance falls short once the account refused a trial holds credits", () => {
    expect(needsFundsVariantOf({ isTrialing: false, isTrialUnavailable: true, availableAmountUsd: 20, minimumDepositUsd: 0.5 })).toEqual({
      name: "not_enough_balance"
    });
  });

  it("says the balance falls short for a paid account, whatever it holds", () => {
    expect(needsFundsVariantOf({ isTrialing: false, availableAmountUsd: 0, minimumDepositUsd: 0.5 })).toEqual({ name: "not_enough_balance" });
  });
});

describe(canRetryRefusedDeploy.name, () => {
  it("offers a retry once the balance covers what the refused deploy needed", () => {
    expect(canRetryRefusedDeploy({ shortfall: { requiredAmountUsd: 0.5, availableAmountUsd: 0 }, balanceUsd: 0.5 })).toBe(true);
  });

  it("offers no retry while the balance still falls short", () => {
    expect(canRetryRefusedDeploy({ shortfall: { requiredAmountUsd: 0.5, availableAmountUsd: 0 }, balanceUsd: 0.49 })).toBe(false);
  });

  it("offers no retry while the balance is unknown", () => {
    expect(canRetryRefusedDeploy({ shortfall: { requiredAmountUsd: 0.5, availableAmountUsd: 0 } })).toBe(false);
  });

  it("offers no retry for a refusal that reported no amounts", () => {
    expect(canRetryRefusedDeploy({ balanceUsd: 20 })).toBe(false);
  });
});

describe(isHeldForTrialCredit.name, () => {
  const shortfall = { requiredAmountUsd: 0.5, availableAmountUsd: 0.43 };

  it("holds a trial whose credit is below the minimum while the balance still falls short", () => {
    const variant = { name: "trial_credit_below_minimum", availableAmountUsd: 0.43, minimumDepositUsd: 0.5 } as const;

    expect(isHeldForTrialCredit({ variant, shortfall, balanceUsd: 0.43 })).toBe(true);
  });

  it("holds a trial whose credit is used up while the balance still falls short", () => {
    expect(
      isHeldForTrialCredit({ variant: { name: "trial_credit_used_up" }, shortfall: { requiredAmountUsd: 0.5, availableAmountUsd: 0 }, balanceUsd: 0 })
    ).toBe(true);
  });

  it("holds a trial whose refusal reported no amounts, since nothing tells when the balance covers it", () => {
    expect(isHeldForTrialCredit({ variant: { name: "trial_credit_used_up" }, balanceUsd: 0 })).toBe(true);
  });

  it("releases a trial once the balance covers what the refused deploy needed", () => {
    expect(isHeldForTrialCredit({ variant: { name: "trial_credit_used_up" }, shortfall, balanceUsd: 0.5 })).toBe(false);
  });

  it("holds an account that was given no free trial, since asking again is refused until it adds credits", () => {
    expect(isHeldForTrialCredit({ variant: { name: "trial_unavailable" }, balanceUsd: 0 })).toBe(true);
  });

  it("never holds a balance that merely falls short, since a smaller deployment can still fit it", () => {
    expect(isHeldForTrialCredit({ variant: { name: "not_enough_balance" }, shortfall, balanceUsd: 0.12 })).toBe(false);
  });
});

describe(needsFundsVariantOfRefusal.name, () => {
  it("reads the trial credit from the amounts the refusal reported", () => {
    expect(
      needsFundsVariantOfRefusal(
        { shortfall: { requiredAmountUsd: 0.5, availableAmountUsd: 0.43 } },
        { isTrialing: true, deployBalanceUsd: 20, minimumDepositUsd: 0.5 }
      )
    ).toEqual({ name: "trial_credit_below_minimum", availableAmountUsd: 0.43, minimumDepositUsd: 0.5 });
  });

  it("reads the trial credit from the deploy balance when the refusal reports no amounts", () => {
    expect(needsFundsVariantOfRefusal({}, { isTrialing: true, deployBalanceUsd: 0, minimumDepositUsd: 0.5 })).toEqual({ name: "trial_credit_used_up" });
  });

  it("says the free trial credit is held when open deployments hold what the refusal found missing", () => {
    expect(
      needsFundsVariantOfRefusal(
        { shortfall: { requiredAmountUsd: 0.5, availableAmountUsd: 0 } },
        { isTrialing: true, minimumDepositUsd: 0.5, heldTrialCreditUsd: 0.98 }
      )
    ).toEqual({ name: "trial_credit_held", heldAmountUsd: 0.98 });
  });

  it("says no free trial is available when the refusal says so", () => {
    expect(needsFundsVariantOfRefusal({ isTrialUnavailable: true }, { isTrialing: true, deployBalanceUsd: 0 })).toEqual({ name: "trial_unavailable" });
  });
});

describe(shortfallPropertiesOf.name, () => {
  it("reports the amounts a refusal carried", () => {
    expect(shortfallPropertiesOf({ shortfall: { requiredAmountUsd: 0.5, availableAmountUsd: 0.12 } })).toEqual({
      requiredAmountUsd: 0.5,
      availableAmountUsd: 0.12
    });
  });

  it("reports nothing for a refusal without amounts", () => {
    expect(shortfallPropertiesOf({})).toEqual({});
  });
});
