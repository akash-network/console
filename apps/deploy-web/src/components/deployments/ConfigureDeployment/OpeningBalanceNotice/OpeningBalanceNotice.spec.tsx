import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { WalletBalance } from "@src/hooks/useWalletBalance";
import type { AnalyticsService } from "@src/services/analytics/analytics.service";
import { NeedsFundsAlert } from "../NeedsFundsAlert/NeedsFundsAlert";
import type { DEPENDENCIES } from "./OpeningBalanceNotice";
import { OpeningBalanceNotice } from "./OpeningBalanceNotice";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

describe(OpeningBalanceNotice.name, () => {
  it("says how much a deployment needs and how much the account has", () => {
    const { analyticsService } = setup({ deployBalanceUsd: 0 });

    expect(screen.getByRole("alert")).toHaveTextContent("Add credits to deploy");
    expect(screen.getByRole("alert")).toHaveTextContent("Starting this deployment takes $0.50 and your balance has $0.00, so you're $0.50 short.");
    expect(analyticsService.track).toHaveBeenCalledTimes(1);
    expect(analyticsService.track).toHaveBeenCalledWith("configure_needs_funds_shown", {
      category: "deployments",
      context: "configure_opening_balance_too_low",
      variant: "not_enough_balance"
    });
  });

  it("opens Add credits over the setup, so the user carries on with it afterwards", async () => {
    const { openAddCredits, analyticsService } = setup({ deployBalanceUsd: 0 });

    await userEvent.click(screen.getByRole("button", { name: "Add credits" }));

    expect(openAddCredits).toHaveBeenCalledWith({
      initialTab: "purchase",
      description: "Add credits to your balance to deploy.",
      context: "configure_opening_balance_too_low",
      nextStepLabel: "Continue setup",
      suggestFirstDeployment: false
    });
    expect(analyticsService.track).toHaveBeenCalledWith("configure_needs_funds_add_credits_clicked", {
      category: "billing",
      context: "configure_opening_balance_too_low",
      variant: "not_enough_balance"
    });
  });

  it("goes away once the balance covers the opening deposit", () => {
    const { rerenderWith } = setup({ deployBalanceUsd: 0.49 });
    expect(screen.getByRole("alert")).toBeInTheDocument();

    rerenderWith({ deployBalanceUsd: 0.5 });

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([
    { account: "an account with enough balance", input: { deployBalanceUsd: 20 } },
    { account: "an account on the trial, which has its own notices", input: { deployBalanceUsd: 0, isTrialing: true } },
    { account: "a suspended account, which can't add credits", input: { deployBalanceUsd: 0, canSpend: false } },
    { account: "an account whose balance is still loading", input: { deployBalanceUsd: undefined } },
    { account: "an account whose opening deposit is still loading", input: { deployBalanceUsd: 0, minimumDepositUsd: null } }
  ])("shows and records nothing for $account", ({ input }) => {
    const { analyticsService } = setup(input);

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(analyticsService.track).not.toHaveBeenCalled();
  });

  type Account = { deployBalanceUsd: number | undefined; minimumDepositUsd?: number | null; isTrialing?: boolean; canSpend?: boolean };

  function setup(input: Account) {
    const openAddCredits = vi.fn();
    const analyticsService = mock<AnalyticsService>();
    const services = mock<ReturnType<typeof DEPENDENCIES.useServices>>({ analyticsService });
    const dependenciesOf = ({ deployBalanceUsd, minimumDepositUsd = 0.5, isTrialing = false, canSpend = true }: Account): typeof DEPENDENCIES => ({
      NeedsFundsAlert,
      useServices: () => services,
      useAddCredits: () => openAddCredits,
      useWallet: () => mock<ReturnType<typeof DEPENDENCIES.useWallet>>({ isTrialing }),
      useAccountStatus: () => mock<ReturnType<typeof DEPENDENCIES.useAccountStatus>>({ canSpend }),
      useWalletBalance: () =>
        Object.assign(mock<ReturnType<typeof DEPENDENCIES.useWalletBalance>>(), {
          balance: deployBalanceUsd === undefined ? null : mock<WalletBalance>({ totalDeploymentGrantsUSD: deployBalanceUsd })
        }),
      useDeploymentFundingConfigQuery: () =>
        Object.assign(mock<ReturnType<typeof DEPENDENCIES.useDeploymentFundingConfigQuery>>(), {
          data: minimumDepositUsd === null ? undefined : { targetRunwayHours: 48, balanceHeadroomUsd: 5, defaultDepositUsd: minimumDepositUsd }
        })
    });
    const { rerender } = render(<OpeningBalanceNotice dependencies={dependenciesOf(input)} />);

    return {
      openAddCredits,
      analyticsService,
      rerenderWith: (change: Partial<Account>) => rerender(<OpeningBalanceNotice dependencies={dependenciesOf({ ...input, ...change })} />)
    };
  }
});
