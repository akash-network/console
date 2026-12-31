"use client";

import type { MouseEvent } from "react";
import React from "react";
import { useEffect, useState } from "react";
import Head from "next/head";
import { useRouter, useSearchParams } from "next/navigation";

import { AddCreditsSheet } from "@src/components/auth/AddCreditsSheet/AddCreditsSheet";
import { OnboardingHeader } from "@src/components/layout/OnboardingHeader/OnboardingHeader";
import type { DeployClickVia } from "@src/components/onboarding-picker/IntentFirstPicker/IntentFirstPicker";
import { IntentFirstPicker } from "@src/components/onboarding-picker/IntentFirstPicker/IntentFirstPicker";
import { SkipOnboardingButton } from "@src/components/onboarding-picker/SkipOnboardingButton/SkipOnboardingButton";
import { TrialActivationStatus } from "@src/components/onboarding-picker/TrialActivationStatus/TrialActivationStatus";
import { useServices } from "@src/context/ServicesProvider";
import { useWallet } from "@src/context/WalletProvider";
import { useMarkAutoDeployStart } from "@src/hooks/useAutoDeployStart/useAutoDeployStart";
import { useFlag } from "@src/hooks/useFlag";
import { useIsOutOfDeployCredit } from "@src/hooks/useIsOutOfDeployCredit/useIsOutOfDeployCredit";
import { useIsTrialUnavailable } from "@src/hooks/useIsTrialUnavailable/useIsTrialUnavailable";
import { useTrialActivation } from "@src/hooks/useTrialActivation/useTrialActivation";
import { useWhen } from "@src/hooks/useWhen";

type AddCreditsPrompt = { context: "out-of-credit" | "trial-unavailable"; templateId: string } | { context: "hackathon-coupon" };

type QueuedDeploy = { templateId: string } | { isCustomImage: true };

const ADD_CREDITS_SHEET_DESCRIPTIONS: Partial<Record<AddCreditsPrompt["context"], string>> = {
  "out-of-credit": "Your balance is too low to start a deployment. Add credits, then continue to deploy this template.",
  "trial-unavailable": "A free trial isn't available for this account. Add credits, then continue to deploy this template."
};

/** One shared object, so the deep-link effect re-running sets identical state and React skips the re-render instead of looping. */
const HACKATHON_COUPON_PROMPT: AddCreditsPrompt = { context: "hackathon-coupon" };

export const DEPENDENCIES = {
  useRouter,
  useSearchParams,
  useWallet,
  useIsOutOfDeployCredit,
  useIsTrialUnavailable,
  useTrialActivation,
  useMarkAutoDeployStart,
  useServices,
  useFlag,
  AddCreditsSheet,
  OnboardingHeader,
  IntentFirstPicker,
  TrialActivationStatus,
  SkipOnboardingButton
};

type OnboardingPickerPageProps = {
  dependencies?: typeof DEPENDENCIES;
};

export function OnboardingPickerPage({ dependencies: d = DEPENDENCIES }: OnboardingPickerPageProps) {
  const router = d.useRouter();
  const { isTrialing, hasWallet } = d.useWallet();
  const { urlService, analyticsService } = d.useServices();
  const [addCreditsPrompt, setAddCreditsPrompt] = useState<AddCreditsPrompt | null>(null);
  const templateIdToDeployAfterCredits = addCreditsPrompt && "templateId" in addCreditsPrompt ? addCreditsPrompt.templateId : undefined;
  const isOutOfCredit = d.useIsOutOfDeployCredit();
  const isTrialUnavailable = d.useIsTrialUnavailable();
  const needsCreditsToDeploy = isOutOfCredit || isTrialUnavailable;
  const { isActivating, isSlow } = d.useTrialActivation();
  const isCoveredByTrial = !needsCreditsToDeploy && (isTrialing || isActivating);
  const [queuedDeploy, setQueuedDeploy] = useState<QueuedDeploy | null>(null);
  const isTrialSettled = hasWallet || isTrialUnavailable;
  const markAutoDeployStart = d.useMarkAutoDeployStart();
  const isHackathonsEnabled = d.useFlag("hackathons");
  const searchParams = d.useSearchParams();
  const showHackathonEntry = isTrialing && isHackathonsEnabled;

  // Deep link for hackathon materials: /onboarding?redeemCoupon=true opens the sheet on the coupon
  // tab. The param is stripped once consumed so closing the sheet or refreshing won't re-open it;
  // until the trial/flag state resolves (both load async) the param stays untouched.
  useEffect(() => {
    if (showHackathonEntry && searchParams?.get("redeemCoupon") === "true") {
      setAddCreditsPrompt(HACKATHON_COUPON_PROMPT);
      router.replace(urlService.onboardingPicker({ intent: searchParams.get("intent") ?? undefined }), { scroll: false });
    }
  }, [showHackathonEntry, searchParams, router, urlService]);

  /** Redirects to the bid-screening view, which auto-starts the deployment from the intent params. */
  function redirectToConfigure(templateId: string) {
    markAutoDeployStart(templateId);
    router.push(urlService.configureDeployment({ templateId, sdlStrategy: "default", bidStrategy: "auto" }));
  }

  function trackDeployClick(option: string, via?: DeployClickVia) {
    analyticsService.track("onboarding_deploy_click", { category: "onboarding", option, via });
    analyticsService.flush();
  }

  function deployTemplate(templateId: string, via?: DeployClickVia) {
    trackDeployClick(templateId, via);
    if (isActivating) {
      setQueuedDeploy({ templateId });
    } else {
      startTemplate(templateId);
    }
  }

  function startTemplate(templateId: string) {
    if (needsCreditsToDeploy) {
      setAddCreditsPrompt({ context: isTrialUnavailable ? "trial-unavailable" : "out-of-credit", templateId });
    } else {
      redirectToConfigure(templateId);
    }
  }

  function openHackathonCoupon() {
    setAddCreditsPrompt(HACKATHON_COUPON_PROMPT);
  }

  function closeAddCreditsPrompt() {
    setAddCreditsPrompt(null);
  }

  function continueAfterAddingCredits() {
    if (templateIdToDeployAfterCredits) {
      redirectToConfigure(templateIdToDeployAfterCredits);
    } else {
      closeAddCreditsPrompt();
    }
  }

  function deployCustomImage(event: MouseEvent<HTMLAnchorElement>) {
    trackDeployClick("custom-image");
    if (isActivating) {
      event.preventDefault();
      setQueuedDeploy({ isCustomImage: true });
    }
  }

  function cancelQueuedDeploy() {
    setQueuedDeploy(null);
  }

  function startQueuedDeploy() {
    if (!queuedDeploy) return;

    setQueuedDeploy(null);
    if ("templateId" in queuedDeploy) startTemplate(queuedDeploy.templateId);
    else router.push(urlService.configureDeployment({ exampleImage: true }));
  }

  useWhen(!!queuedDeploy && !!isTrialSettled, startQueuedDeploy);
  useWhen(!!queuedDeploy && !isActivating && !isTrialSettled, cancelQueuedDeploy);

  const addCreditsSheet = (
    <d.AddCreditsSheet
      open={addCreditsPrompt !== null}
      context={addCreditsPrompt?.context}
      description={addCreditsPrompt ? ADD_CREDITS_SHEET_DESCRIPTIONS[addCreditsPrompt.context] : undefined}
      onOpenChange={open => (!open ? closeAddCreditsPrompt() : undefined)}
      onRedeemed={closeAddCreditsPrompt}
      initialTab={addCreditsPrompt?.context === "hackathon-coupon" ? "coupon" : "purchase"}
      nextStepLabel={templateIdToDeployAfterCredits ? "Continue to deploy" : undefined}
      onDone={continueAfterAddingCredits}
    />
  );

  return (
    <>
      <PageHead />
      <div className="flex min-h-dvh flex-col bg-background">
        <d.OnboardingHeader />
        {queuedDeploy && isActivating ? (
          <div className="mx-auto flex w-full max-w-[720px] flex-1 flex-col items-center justify-center gap-6 px-5 py-12">
            <div className="w-full">
              <d.TrialActivationStatus isSlow={isSlow} hasQueuedDeploy onCancelQueuedDeploy={cancelQueuedDeploy} />
            </div>
            <d.SkipOnboardingButton source="picker" label="Skip for now" />
          </div>
        ) : (
          <>
            {isActivating && (
              <div className="mx-auto w-full max-w-[1020px] px-5 pt-6">
                <d.TrialActivationStatus isSlow={isSlow} />
              </div>
            )}
            <d.IntentFirstPicker
              isOutOfCredit={needsCreditsToDeploy}
              isCoveredByTrial={isCoveredByTrial}
              onDeployTemplate={deployTemplate}
              onDeployImage={deployCustomImage}
              onRedeemCoupon={showHackathonEntry ? openHackathonCoupon : undefined}
            />
          </>
        )}
        {addCreditsSheet}
      </div>
    </>
  );
}

function PageHead() {
  return (
    <Head>
      <title>Onboarding | Akash Console</title>
      <meta name="description" content="Deploy your first app on Akash Network with our onboarding flow. Get a live URL in about 30 seconds." />
    </Head>
  );
}
