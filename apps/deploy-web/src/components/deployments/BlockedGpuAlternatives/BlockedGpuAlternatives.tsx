"use client";

import type { ReactNode } from "react";
import { useId } from "react";
import { Button } from "@akashnetwork/ui/components";
import { ExternalLink } from "lucide-react";
import { useRouter } from "next/navigation";

import type { RunnableModel } from "@src/components/onboarding-picker/onboarding-catalog/onboarding-catalog";
import { describeModelGpu } from "@src/components/onboarding-picker/onboarding-catalog/onboarding-catalog";
import { useTrialRunnableModels } from "@src/components/onboarding-picker/onboarding-catalog/useTrialRunnableModels";
import { useServices } from "@src/context/ServicesProvider";
import { useAddCredits } from "@src/hooks/useAddCredits";
import { useMarkAutoDeployStart } from "@src/hooks/useAutoDeployStart/useAutoDeployStart";
import { useCoversOpeningDeposit } from "@src/hooks/useCoversOpeningDeposit/useCoversOpeningDeposit";
import { useGpuHourlyPriceEstimate } from "@src/hooks/useGpuHourlyPriceEstimate/useGpuHourlyPriceEstimate";
import type { ServiceType } from "@src/types";
import type { AkashMlModel, BlockedGpuPlacement } from "./akashMlModels";
import { buildAkashMlUrl, findAkashMlModel } from "./akashMlModels";

export const DEPENDENCIES = {
  useServices,
  useRouter,
  useAddCredits,
  useCoversOpeningDeposit,
  useTrialRunnableModels,
  useMarkAutoDeployStart,
  useGpuHourlyPriceEstimate
};

type AlternativeOption = "akashml" | "smaller_model" | "add_credits" | "request_hardware";

type Alternative = { option: AlternativeOption; title: string; description: string; renderAction: (isPrimary: boolean) => ReactNode };

const ADD_CREDITS_DESCRIPTION = "Add credits to rent high-end GPUs, along with longer runtimes and the full Console.";

const LOCKED_GPU_ADD_CREDITS_DESCRIPTION =
  "GPUs aren't included in your free trial. Add credits to rent any GPU, along with longer runtimes and the full Console.";

type Props = {
  templateId?: string;
  placement: BlockedGpuPlacement;
  isEveryGpuLocked?: boolean;
  /** The deployment's services, read for the price of the GPUs they ask for. */
  services?: ServiceType[];
  /** No provider can host the configuration, so credits alone would not get it running. */
  isUnhostable?: boolean;
  onRequestHardware?: () => void;
  dependencies?: typeof DEPENDENCIES;
};

export function BlockedGpuAlternatives({
  templateId,
  placement,
  isEveryGpuLocked = false,
  services,
  isUnhostable = false,
  onRequestHardware,
  dependencies: d = DEPENDENCIES
}: Props) {
  const headingId = useId();
  const { analyticsService, urlService } = d.useServices();
  const router = d.useRouter();
  const openAddCredits = d.useAddCredits();
  const coversOpeningDeposit = d.useCoversOpeningDeposit();
  const { models } = d.useTrialRunnableModels();
  const markAutoDeployStart = d.useMarkAutoDeployStart();
  const hourlyPriceUsd = d.useGpuHourlyPriceEstimate(isEveryGpuLocked ? services : undefined);
  const akashMlModel = findAkashMlModel(templateId);
  const smallerModel = coversOpeningDeposit && !isEveryGpuLocked ? models[0] : undefined;

  function trackAlternativeClick(option: AlternativeOption) {
    analyticsService.track("trial_gpu_alternative_click", { category: "onboarding", option, placement, templateId, ...(isUnhostable && { isUnhostable }) });
  }

  function openAkashMl() {
    trackAlternativeClick("akashml");
    analyticsService.track("akashml_link_click", { category: "onboarding", placement, templateId });
  }

  function deploySmallerModel(model: RunnableModel) {
    trackAlternativeClick("smaller_model");
    analyticsService.flush();
    markAutoDeployStart(model.template.templateId);
    router.push(urlService.configureDeployment({ templateId: model.template.templateId, sdlStrategy: "default", bidStrategy: "auto" }));
  }

  function addCredits() {
    trackAlternativeClick("add_credits");
    openAddCredits({
      ...(isEveryGpuLocked
        ? {
            initialTab: "purchase",
            description: LOCKED_GPU_ADD_CREDITS_DESCRIPTION,
            context: "trial_gpu_locked",
            suggestFirstDeployment: false,
            trialGpu: { hourlyPriceUsd, isGpuOnlyPrice: true }
          }
        : { initialTab: "purchase", description: ADD_CREDITS_DESCRIPTION, context: "trial_gpu_block", suggestFirstDeployment: false }),
      ...(isUnhostable && { isUnhostable })
    });
  }

  function requestHardware() {
    trackAlternativeClick("request_hardware");
    onRequestHardware?.();
  }

  const addCreditsAlternative: Alternative = {
    option: "add_credits",
    title: isEveryGpuLocked ? "Add credits to unlock GPUs" : "Add credits",
    description: isEveryGpuLocked ? "Rent any GPU on Akash and get longer runtimes." : "Rent this GPU and get longer runtimes.",
    renderAction: isPrimary => (
      <Button type="button" size="sm" variant={isPrimary ? "default" : "outline"} onClick={addCredits}>
        Add credits
      </Button>
    )
  };
  const akashMlAlternatives = akashMlModel ? [describeAkashMlAlternative(akashMlModel, buildAkashMlUrl(akashMlModel, placement), openAkashMl)] : [];
  const requestHardwareAlternatives = isUnhostable ? [describeRequestHardwareAlternative(requestHardware)] : [];
  const trialAlternatives: Alternative[] = isEveryGpuLocked
    ? [addCreditsAlternative, ...akashMlAlternatives]
    : [
        ...akashMlAlternatives,
        ...(smallerModel ? [describeSmallerModelAlternative(smallerModel, () => deploySmallerModel(smallerModel))] : []),
        addCreditsAlternative
      ];
  const alternatives = [...requestHardwareAlternatives, ...trialAlternatives];

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-col gap-1">
        <h3 id={headingId} className="text-sm font-semibold text-card-foreground">
          {isEveryGpuLocked ? "GPUs aren't included in your free trial" : "Your free trial can't use this GPU"}
        </h3>
        <p className="text-xs leading-5 text-muted-foreground">
          {isUnhostable ? UNHOSTABLE_SUMMARY : isEveryGpuLocked ? describeLockedGpuOptions(!!akashMlModel) : "Here are your other options."}
        </p>
      </div>
      <ul className="flex flex-col gap-2">
        {alternatives.map((alternative, index) => (
          <li key={alternative.option} className="flex flex-col items-start gap-2 rounded-md border border-border bg-background p-3">
            <div className="flex flex-col gap-0.5">
              <p className="text-sm font-medium text-foreground">{alternative.title}</p>
              <p className="text-xs leading-5 text-muted-foreground">{alternative.description}</p>
            </div>
            {alternative.renderAction(index === 0)}
          </li>
        ))}
      </ul>
    </section>
  );
}

const UNHOSTABLE_SUMMARY =
  "No provider can host this configuration right now, so credits alone won't get it running. Change the configuration or request this hardware first.";

const LOCKED_GPU_RATIONALE =
  "You can still request bids to see which providers can run it. You add credits only when you deploy, so you know a GPU is available before you pay.";

function describeLockedGpuOptions(offersAkashMl: boolean) {
  return offersAkashMl ? `${LOCKED_GPU_RATIONALE} Or run the model on AkashML.` : LOCKED_GPU_RATIONALE;
}

function describeRequestHardwareAlternative(onRequest: () => void): Alternative {
  return {
    option: "request_hardware",
    title: "Request this hardware",
    description: "We look for a provider that can host it and come back with offers.",
    renderAction: isPrimary => (
      <Button type="button" size="sm" variant={isPrimary ? "default" : "outline"} onClick={onRequest}>
        Request hardware
      </Button>
    )
  };
}

function describeAkashMlAlternative(model: AkashMlModel, href: string, onOpen: () => void): Alternative {
  return {
    option: "akashml",
    title: `Run ${model.name} on AkashML`,
    description: "The same model family as a hosted API. You pay per token, with no GPU to rent.",
    renderAction: isPrimary => (
      <Button size="sm" variant={isPrimary ? "default" : "outline"} className="gap-2" asChild>
        <a href={href} target="_blank" rel="noopener" onClick={onOpen}>
          Open AkashML
          <ExternalLink className="h-3.5 w-3.5" />
        </a>
      </Button>
    )
  };
}

function describeSmallerModelAlternative(model: RunnableModel, onDeploy: () => void): Alternative {
  return {
    option: "smaller_model",
    title: "Try a smaller model",
    description: `${model.template.name} fits your trial. ${describeModelGpu(model)} right now.`,
    renderAction: isPrimary => (
      <Button type="button" size="sm" variant={isPrimary ? "default" : "outline"} onClick={onDeploy}>
        Deploy {model.template.name}
      </Button>
    )
  };
}
