import type { FC } from "react";
import { useEffect } from "react";

import { useServices } from "@src/context/ServicesProvider";
import { useWallet } from "@src/context/WalletProvider";
import { useAccountStatus } from "@src/hooks/useAccountStatus/useAccountStatus";
import { useAddCredits } from "@src/hooks/useAddCredits";
import { useWalletBalance } from "@src/hooks/useWalletBalance";
import { useDeploymentFundingConfigQuery } from "@src/queries/useDeploymentFundingConfigQuery";
import type { DepositShortfall } from "../depositShortfall/depositShortfall";
import { NeedsFundsAlert } from "../NeedsFundsAlert/NeedsFundsAlert";
import type { NeedsFundsVariant } from "../needsFundsVariant/needsFundsVariant";

export const DEPENDENCIES = {
  NeedsFundsAlert,
  useServices,
  useWallet,
  useAccountStatus,
  useAddCredits,
  useWalletBalance,
  useDeploymentFundingConfigQuery
};

const CONTEXT = "configure_opening_balance_too_low";
const VARIANT: NeedsFundsVariant = { name: "not_enough_balance" };

type Props = {
  dependencies?: typeof DEPENDENCIES;
};

/** Trials are left out because the funding banner already tells them. */
export const OpeningBalanceNotice: FC<Props> = ({ dependencies: d = DEPENDENCIES }) => {
  const { analyticsService } = d.useServices();
  const { isTrialing } = d.useWallet();
  const { canSpend } = d.useAccountStatus();
  const openAddCredits = d.useAddCredits();
  const availableAmountUsd = d.useWalletBalance().balance?.totalDeploymentGrantsUSD;
  const requiredAmountUsd = d.useDeploymentFundingConfigQuery().data?.defaultDepositUsd;
  const shortfall = !isTrialing && canSpend ? shortfallOf(requiredAmountUsd, availableAmountUsd) : undefined;
  const isShown = !!shortfall;

  useEffect(
    function trackNoticeShown() {
      if (isShown) analyticsService.track("configure_needs_funds_shown", { category: "deployments", context: CONTEXT, variant: VARIANT.name });
    },
    [isShown, analyticsService]
  );

  if (!shortfall) return null;

  const addCredits = () => {
    analyticsService.track("configure_needs_funds_add_credits_clicked", { category: "billing", context: CONTEXT, variant: VARIANT.name });
    openAddCredits({
      initialTab: "purchase",
      description: "Add credits to your balance to deploy.",
      context: CONTEXT,
      nextStepLabel: "Continue setup",
      suggestFirstDeployment: false
    });
  };

  return (
    <div className="px-4 pt-4 sm:px-6">
      <d.NeedsFundsAlert variant={VARIANT} shortfall={shortfall} onAddCredits={addCredits} />
    </div>
  );
};

function shortfallOf(requiredAmountUsd: number | undefined, availableAmountUsd: number | undefined): DepositShortfall | undefined {
  if (requiredAmountUsd === undefined || availableAmountUsd === undefined || availableAmountUsd >= requiredAmountUsd) return undefined;
  return { requiredAmountUsd, availableAmountUsd };
}
