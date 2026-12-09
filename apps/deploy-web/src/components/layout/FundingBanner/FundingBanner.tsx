"use client";
import { Banner } from "@akashnetwork/ui/components";
import { usePathname, useRouter } from "next/navigation";

import { useGetStartedQuickPicks } from "@src/components/projects/GetStartedChecklist/useGetStartedQuickPicks";
import { useServices } from "@src/context/ServicesProvider";
import { useWallet } from "@src/context/WalletProvider";
import { useAddCredits } from "@src/hooks/useAddCredits";
import { useMarkAutoDeployStart } from "@src/hooks/useAutoDeployStart/useAutoDeployStart";
import { useIsOutOfDeployCredit } from "@src/hooks/useIsOutOfDeployCredit/useIsOutOfDeployCredit";
import { useLeaseExistenceQuery } from "@src/queries/useLeaseQuery";

const FREE_PLAN_SHEET_DESCRIPTION = "You're on the free plan, with CPU deployments only. Unlock GPUs, unlimited runtime, and the full Console.";
const TRIAL_CREDIT_USED_UP_SHEET_DESCRIPTION = "Your free trial credit is used up. Add credits to keep deploying, with GPUs and unlimited runtime unlocked.";
const DEPLOYMENT_CREATION_PATH = "/new-deployment";

export const DEPENDENCIES = {
  useAddCredits,
  useIsOutOfDeployCredit,
  useWallet,
  useLeaseExistenceQuery,
  usePathname,
  useRouter,
  useMarkAutoDeployStart,
  useGetStartedQuickPicks,
  useServices
};

interface FundingBannerProps {
  dependencies?: typeof DEPENDENCIES;
}

export function FundingBanner({ dependencies: d = DEPENDENCIES }: FundingBannerProps) {
  const openAddCredits = d.useAddCredits();
  const isTrialCreditUsedUp = d.useIsOutOfDeployCredit();
  const { address, hasWallet } = d.useWallet();
  const leaseExistenceQuery = d.useLeaseExistenceQuery(address, { enabled: hasWallet && !!address, refetchOnMount: false });

  if (isTrialCreditUsedUp) {
    return (
      <Banner
        variant="warning"
        onClick={() =>
          openAddCredits({ initialTab: "purchase", description: TRIAL_CREDIT_USED_UP_SHEET_DESCRIPTION, context: "funding_banner_trial_credit_used_up" })
        }
      >
        <span>
          <span className="font-semibold">Your free trial credit is used up</span> · Add credits to keep deploying. Your first purchase gets up to $100 free.
        </span>
      </Banner>
    );
  }

  if (leaseExistenceQuery.isLoading) {
    return null;
  }

  if (leaseExistenceQuery.data === false) {
    return <FirstDeploymentBanner dependencies={d} />;
  }

  return (
    <Banner variant="info" onClick={() => openAddCredits({ initialTab: "purchase", description: FREE_PLAN_SHEET_DESCRIPTION, context: "funding_banner" })}>
      <span>
        <span className="font-semibold">Get $100</span> · Purchase your first credits and get up to $100 free. Access the full GPU marketplace and unlimited
        deployments.
      </span>
    </Banner>
  );
}

function FirstDeploymentBanner({ dependencies: d }: Required<FundingBannerProps>) {
  const pathname = d.usePathname();
  const router = d.useRouter();
  const markAutoDeployStart = d.useMarkAutoDeployStart();
  const [quickPick] = d.useGetStartedQuickPicks();
  const { urlService, analyticsService } = d.useServices();
  const isCreatingDeployment = !!pathname?.startsWith(DEPLOYMENT_CREATION_PATH);

  if (!quickPick || isCreatingDeployment) {
    return (
      <Banner variant="info">
        <span>
          <span className="font-semibold">Your first deployment is free</span> · It runs on your trial credit.
        </span>
      </Banner>
    );
  }

  const deployQuickPick = () => {
    analyticsService.track("funding_banner_deploy_click", { category: "onboarding", option: quickPick.templateId });
    markAutoDeployStart(quickPick.templateId);
    router.push(urlService.configureDeployment({ templateId: quickPick.templateId, sdlStrategy: "default", bidStrategy: "auto" }));
  };

  return (
    <Banner variant="info" onClick={deployQuickPick}>
      <span>
        <span className="font-semibold">Your first deployment is free</span> · Launch {quickPick.label} in one click. It runs on your trial credit.
      </span>
    </Banner>
  );
}
