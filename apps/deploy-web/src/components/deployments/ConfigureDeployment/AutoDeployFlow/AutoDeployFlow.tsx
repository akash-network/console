"use client";
import type { FC } from "react";
import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

import Layout from "@src/components/layout/Layout";
import { budgetAccessFor } from "@src/components/projects/projectSpend";
import { useActiveOrganization } from "@src/context/OrganizationProvider/OrganizationProvider";
import { useServices } from "@src/context/ServicesProvider";
import { useWallet } from "@src/context/WalletProvider";
import { useAddCredits } from "@src/hooks/useAddCredits";
import type { DeployProgressState } from "@src/hooks/useAutoDeploymentFlow/deployPhases";
import { useAutoDeploymentFlow } from "@src/hooks/useAutoDeploymentFlow/useAutoDeploymentFlow";
import { useWalletBalance } from "@src/hooks/useWalletBalance";
import { useDeploymentFundingConfigQuery } from "@src/queries/useDeploymentFundingConfigQuery";
import { UrlService } from "@src/utils/urlUtils";
import { PhasedDeployProgressScene } from "../DeployProgressOverlay/PhasedDeployProgressScene";
import { canRetryRefusedDeploy, needsFundsVariantOfRefusal, shortfallPropertiesOf } from "../needsFundsVariant/needsFundsVariant";
import type { ResumeResolution } from "../ResumeDeploymentGuard/ResumeDeploymentGuard";
import type { DeploymentFlow } from "../useDeploymentFlow/useDeploymentFlow";
import { useResumeAfterCredits } from "../useResumeAfterCredits/useResumeAfterCredits";

export const DEPENDENCIES = {
  Layout,
  PhasedDeployProgressScene,
  useAutoDeploymentFlow,
  useServices,
  useAddCredits,
  useActiveOrganization,
  useRouter,
  useWallet,
  useWalletBalance,
  useDeploymentFundingConfigQuery
};

const NEEDS_FUNDS_CONTEXT = "auto_deploy_needs_funds";

type Props = {
  /** Display name shown in the progress panel ("Deploying {templateName}"). */
  templateName: string;
  /** The resolved SDL to deploy, already derived from the intent's template on the configure screen. */
  sdl: string;
  /** The resume resolution from the {@link ResumeDeploymentGuard}: any live leases to reconstruct so the manifest re-sends. */
  resume: ResumeResolution;
  /** The shared base flow, created once by the `DeploymentFlowProvider` (seeded from the resolved intent, including a resumed dseq). */
  flow: DeploymentFlow;
  dependencies?: typeof DEPENDENCIES;
};

/**
 * The auto-deploy experience of the bid-screening view: when a deploy button of the console opened the configure intent
 * `sdl-strategy=default` + `bid-strategy=auto`, the screen skips the manual form and drives the deployment automatically through the
 * globe + phased progress panel (create deployment → matching providers → preparing), following the api through
 * the match and lease when it takes them on, then lands on the deployment. The base flow comes from the
 * `DeploymentFlowProvider` (shared with the manual branch), so this component only autopilots over it.
 * Spend-readiness is enforced server-side: a create against a still-provisioning trial wallet gets a retriable 409,
 * which the create mutation retries until activation lands.
 *
 * The created deployment's dseq is written into the URL by the underlying `useDeploymentFlow` state machine (the
 * phased flow autopilots over it), so a reload finds the same deployment instead of creating a new one. A reload
 * never autopilots: it opens that deployment in the manual form, or on its page once a lease exists or is underway.
 * Deploy-success navigation is likewise owned by that flow's built-in redirect.
 */
export const AutoDeployFlow: FC<Props> = ({ templateName, sdl, resume, flow, dependencies: d = DEPENDENCIES }) => {
  const { publicConfig, analyticsService } = d.useServices();
  const openAddCredits = d.useAddCredits();
  const { activeOrganization, projectsEnabled } = d.useActiveOrganization();
  const router = d.useRouter();
  const { state, progressPercent, phases, matchedProviderAddress, recommendedBidIds, tryAgain, stopAutopilot } = d.useAutoDeploymentFlow({
    sdl,
    resumeLeases: resume.activeLeases,
    flow
  });
  const refusingProjectId = budgetRefusingProjectIdOf(state);
  const canOpenProjectBudget = projectsEnabled && budgetAccessFor(activeOrganization?.role, undefined).canManage;
  const refusedForFunds = state.kind === "error" && state.reason === "needs-funds" ? state : undefined;
  const { isTrialing } = d.useWallet();
  const deployBalanceUsd = d.useWalletBalance().balance?.totalDeploymentGrantsUSD;
  const minimumDepositUsd = d.useDeploymentFundingConfigQuery().data?.defaultDepositUsd;
  const isRetryRefusedAgain = !!refusedForFunds && !canRetryRefusedDeploy({ shortfall: refusedForFunds.shortfall, balanceUsd: deployBalanceUsd });
  const isFundsRefusalTracked = useRef(false);
  const tryAgainAfterCredits = useResumeAfterCredits({
    isRefusedForFunds: !!refusedForFunds,
    resume: () => {
      analyticsService.track("add_credits_resumed_deploy", { category: "billing", context: NEEDS_FUNDS_CONTEXT });
      tryAgain();
    }
  });

  useEffect(
    function trackFundsRefusalShown() {
      if (!refusedForFunds) {
        isFundsRefusalTracked.current = false;
        return;
      }
      if (isFundsRefusalTracked.current) return;
      isFundsRefusalTracked.current = true;
      analyticsService.track("configure_needs_funds_shown", {
        category: "deployments",
        context: NEEDS_FUNDS_CONTEXT,
        variant: needsFundsVariantOfRefusal(refusedForFunds, { isTrialing, deployBalanceUsd, minimumDepositUsd }).name,
        ...shortfallPropertiesOf(refusedForFunds)
      });
    },
    [refusedForFunds, analyticsService, isTrialing, deployBalanceUsd, minimumDepositUsd]
  );

  /** Halts the autopilot first, since the bid-strategy change only unmounts this flow once the URL propagates. */
  function handOffToManualPick(bidIdsToSelect: string[]) {
    stopAutopilot();
    flow.actions.setBidStrategy("select", bidIdsToSelect);
  }

  return (
    <d.Layout background="white" disableContainer containerClassName="flex min-h-page-viewport flex-col lg:h-page-viewport">
      <d.PhasedDeployProgressScene
        templateName={templateName}
        state={state}
        progressPercent={progressPercent}
        phases={phases}
        focusedProviderAddress={matchedProviderAddress}
        onTryAgain={isRetryRefusedAgain ? undefined : tryAgain}
        onTryAnotherProvider={() => handOffToManualPick([])}
        onAddFunds={() => {
          openAddCredits({
            initialTab: "purchase",
            description: `Add credits to your balance to deploy ${templateName}.`,
            context: NEEDS_FUNDS_CONTEXT,
            nextStepLabel: "Continue to deploy",
            onCreditsAdded: tryAgainAfterCredits
          });
        }}
        onViewProject={refusingProjectId && canOpenProjectBudget ? () => router.push(UrlService.project(refusingProjectId)) : undefined}
        onContactSupport={() => {
          window.open(publicConfig.NEXT_PUBLIC_CONTACT_SUPPORT_URL, "_blank", "noopener,noreferrer");
        }}
        onChooseProvider={() => {
          analyticsService.track("onboarding_choose_provider_click", {
            category: "onboarding",
            templateName,
            dseq: flow.dseq,
            numberOfBids: flow.bids.length
          });
          handOffToManualPick(recommendedBidIds);
        }}
      />
    </d.Layout>
  );
};

function budgetRefusingProjectIdOf(state: DeployProgressState): string | undefined {
  return state.kind === "error" && state.reason === "budget-exceeded" ? state.projectId : undefined;
}
