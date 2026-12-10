import type { ReactNode } from "react";
import type { FieldErrors } from "react-hook-form";
import { useFormContext } from "react-hook-form";
import { Button, Snackbar } from "@akashnetwork/ui/components";
import type { SnackbarKey } from "notistack";
import { useSnackbar } from "notistack";

import { browserEnvConfig } from "@src/config/browser-env.config";
import { useServices } from "@src/context/ServicesProvider";
import { useAddCredits } from "@src/hooks/useAddCredits";
import { useGpuModels, useTrialGpuAvailability } from "@src/queries/useGpuQuery";
import { useCachedNotBiddingProviderCount, useCachedScreenedProviderCount } from "@src/queries/useScreenedProviders";
import type { SdlBuilderFormValuesType, ServiceType } from "@src/types";
import { requestsAnyGpu } from "@src/utils/deploymentData/v1beta3";
import { generateSdl } from "@src/utils/sdl/sdlGenerator";
import { resolveSdlSecrets, unresolvedSecretMessage } from "@src/utils/sdl/sdlSecrets";
import { validateGeneratedSdl } from "@src/utils/sdl/validateGeneratedSdl";
import type { TrialResourceLimit } from "../ConfigurationPane/HardwareSection/trialResourceLimit/trialResourceLimit";
import {
  describeDeploymentSize,
  describeTrialResourceLimit,
  exceedsTrialResourceLimit,
  fitServicesToTrialResourceLimit,
  measureDeploymentSize
} from "../ConfigurationPane/HardwareSection/trialResourceLimit/trialResourceLimit";
import { useTrialGate } from "../ConfigurationPane/HardwareSection/useTrialGate/useTrialGate";
import { useTrialResourceLimit } from "../ConfigurationPane/HardwareSection/useTrialResourceLimit/useTrialResourceLimit";
import { useInheritedSecrets } from "../InheritedSecretsProvider/InheritedSecretsProvider";
import type { DeploymentFlow } from "../useDeploymentFlow/useDeploymentFlow";
import { listInvalidFieldMessages, listInvalidFieldPaths } from "./invalidFieldMessages";
import type { TrialGpuBlockSummary } from "./trialGpuFit";
import { describeTrialGpuBlocks, listFreeTrialGpus, moveServicesToTrialGpus, nameTrialGpu, summarizeTrialGpuBlocks } from "./trialGpuFit";

export const DEPENDENCIES = {
  useSnackbar,
  useAddCredits,
  useGpuModels,
  useTrialGpuAvailability,
  Snackbar,
  Button,
  // eslint-disable-next-line akash/dependencies-component-or-hook
  generateSdl,
  // eslint-disable-next-line akash/dependencies-component-or-hook
  validateGeneratedSdl,
  // eslint-disable-next-line akash/dependencies-component-or-hook
  resolveSdlSecrets,
  useInheritedSecrets,
  useTrialGate,
  useTrialResourceLimit,
  useCachedScreenedProviderCount,
  useCachedNotBiddingProviderCount,
  useServices
};

type Input = {
  flow: DeploymentFlow;
  deploymentName: string;
  onInvalid?: (errors: FieldErrors<SdlBuilderFormValuesType>) => void;
};

/** Named for analytics, so a refused click can be told apart from one that never reached a deployment. */
type SubmitBlockReason = "invalid_field" | "sdl_invalid" | "unresolved_secret" | "trial_gpu" | "trial_size_limit";

/** Offers a way past the block; `dismiss` closes the snackbar that offers it. */
type RenderBlockActions = (dismiss: () => void) => ReactNode;

type SubmitBlock = { reason: SubmitBlockReason; message: string; renderActions?: RenderBlockActions };

const FITTED_FIELD_OPTIONS = { shouldDirty: true, shouldValidate: true } as const;

const LARGER_DEPLOYMENTS_OFFER = {
  description: "Add credits to deploy larger workloads, along with longer runtimes and the full Console.",
  context: "trial_size_limit"
};

const EXCLUDED_GPU_OFFER = {
  description: "Add credits to rent high-end GPUs, along with longer runtimes and the full Console.",
  context: "configure_choose_provider_trial_gpu"
};

const LOCKED_GPU_OFFER = {
  description: "GPUs aren't included in your free trial. Add credits to run this deployment on any GPU, along with longer runtimes and the full Console.",
  context: "configure_choose_provider_trial_gpu_locked"
};

const LOCKED_GPU_MESSAGE = "This deployment requests a GPU. GPUs aren't included in your free trial.";

const ONLY_TRIAL_GPUS_NOTE = "It now uses only GPU models your trial allows.";

const NO_GPU_MODELS: readonly string[] = [];

/** Regenerates the SDL from the values the form just accepted, never a prop snapshot, so validation and creation act on the same spec. */
export function useRequestQuotes({ flow, deploymentName, onInvalid }: Input, dependencies: typeof DEPENDENCIES = DEPENDENCIES) {
  const d = dependencies;
  const { handleSubmit, getValues, setValue } = useFormContext<SdlBuilderFormValuesType>();
  const { enqueueSnackbar, closeSnackbar } = d.useSnackbar();
  const openAddCredits = d.useAddCredits();
  const { analyticsService } = d.useServices();
  const { isRestricted, isGpuLocked } = d.useTrialGate();
  const trialBlockedGpuModels = isRestricted ? browserEnvConfig.NEXT_PUBLIC_MANAGED_WALLET_TRIAL_BLOCKED_GPU_MODELS : NO_GPU_MODELS;
  const { data: gpuCatalog } = d.useGpuModels();
  const freeTrialGpus = listFreeTrialGpus(d.useTrialGpuAvailability({ enabled: isRestricted }).data, trialBlockedGpuModels);
  const trialGpuToSwitchTo = freeTrialGpus?.[0];
  const trialResourceLimit = d.useTrialResourceLimit();
  const inheritedSecrets = d.useInheritedSecrets();
  const countScreenedProviders = d.useCachedScreenedProviderCount();
  const countNotBiddingProviders = d.useCachedNotBiddingProviderCount();

  function explainWhySubmitIsBlocked(reasons: string[], renderActions?: RenderBlockActions) {
    const snackbar: { key?: SnackbarKey } = {};
    const dismiss = () => closeSnackbar(snackbar.key);
    snackbar.key = enqueueSnackbar(
      <d.Snackbar
        title="Your deployment can't be submitted yet"
        subTitle={
          <>
            <ul className="list-disc pl-4">
              {reasons.map(reason => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
            {renderActions && <div className="mt-3 flex flex-wrap gap-2">{renderActions(dismiss)}</div>}
          </>
        }
        iconVariant="error"
      />,
      renderActions ? { variant: "error", persist: true } : { variant: "error" }
    );
  }

  function refuseSubmit(
    reasons: SubmitBlockReason[],
    messages: string[],
    { renderActions, ...details }: { invalidFields?: string[]; renderActions?: RenderBlockActions } = {}
  ) {
    analyticsService.track("configure_choose_provider_blocked", { category: "deployments", reasons: [...new Set(reasons)], ...details });
    explainWhySubmitIsBlocked(messages, renderActions);
  }

  /** Undefined unless every trial rule the deployment breaks can be met without the user picking anything. */
  function fitServicesToTrial(services: ServiceType[], exceededLimit: TrialResourceLimit | undefined) {
    const servicesOnTrialGpus = moveServicesToTrialGpus(services, trialGpuToSwitchTo, trialBlockedGpuModels);
    return servicesOnTrialGpus && exceededLimit ? fitServicesToTrialResourceLimit(servicesOnTrialGpus, exceededLimit) : servicesOnTrialGpus;
  }

  function nameGpuToSwitchTo({ needsSwitch }: TrialGpuBlockSummary) {
    return needsSwitch && trialGpuToSwitchTo ? nameTrialGpu(trialGpuToSwitchTo, gpuCatalog) : undefined;
  }

  function trackTrialGpuSwitch({ excludedModels, needsSwitch }: TrialGpuBlockSummary, isSizeFitted: boolean) {
    analyticsService.track("configure_trial_gpu_switched", {
      category: "deployments",
      excludedModels,
      ...(needsSwitch && trialGpuToSwitchTo ? { switchedTo: `${trialGpuToSwitchTo.vendor}/${trialGpuToSwitchTo.model}` } : {}),
      isSizeFitted
    });
  }

  /** Fits the services as they are at the click, since the user can edit them while the block stays on screen. */
  function fitCurrentServicesToTrial(exceededLimit: TrialResourceLimit | undefined) {
    const currentServices = getValues().services;
    const fittedServices = fitServicesToTrial(currentServices, exceededLimit);
    if (!fittedServices) return;
    const movedGpuModels = fittedServices.map((service, index) => service.profile.gpuModels !== currentServices[index].profile.gpuModels);
    const hasMovedGpuModels = movedGpuModels.includes(true);
    if (!exceededLimit && !hasMovedGpuModels) return;
    const gpuBlocks = summarizeTrialGpuBlocks(currentServices, trialBlockedGpuModels);
    fittedServices.forEach((service, index) => {
      if (exceededLimit) {
        setValue(`services.${index}.profile.cpu`, service.profile.cpu, FITTED_FIELD_OPTIONS);
        setValue(`services.${index}.profile.ram`, service.profile.ram, FITTED_FIELD_OPTIONS);
        setValue(`services.${index}.profile.ramUnit`, service.profile.ramUnit, FITTED_FIELD_OPTIONS);
      }
      if (movedGpuModels[index]) {
        setValue(`services.${index}.profile.gpuModels`, service.profile.gpuModels, FITTED_FIELD_OPTIONS);
      }
    });
    if (exceededLimit) analyticsService.track("configure_trial_size_fitted", { category: "deployments" });
    if (hasMovedGpuModels) trackTrialGpuSwitch(gpuBlocks, !!exceededLimit);
    enqueueSnackbar(
      <d.Snackbar
        title={exceededLimit ? "Resized to fit your free trial" : nameAppliedGpuFit(nameGpuToSwitchTo(gpuBlocks))}
        subTitle={describeAppliedTrialFit(fittedServices, { isResized: !!exceededLimit, hasMovedGpuModels })}
        iconVariant="success"
      />,
      { variant: "success" }
    );
  }

  function offerWaysPastTrialBlocks(
    services: ServiceType[],
    { isGpuBlocked, exceededLimit }: { isGpuBlocked: boolean; exceededLimit: TrialResourceLimit | undefined }
  ): RenderBlockActions {
    const gpuToSwitchTo = nameGpuToSwitchTo(summarizeTrialGpuBlocks(services, trialBlockedGpuModels));
    const fitLabel = fitServicesToTrial(services, exceededLimit) && nameTrialFit(gpuToSwitchTo, !!exceededLimit);
    const addCreditsOffer = isGpuBlocked ? EXCLUDED_GPU_OFFER : LARGER_DEPLOYMENTS_OFFER;
    return dismiss => (
      <>
        {fitLabel && (
          <d.Button
            type="button"
            size="sm"
            onClick={() => {
              fitCurrentServicesToTrial(exceededLimit);
              dismiss();
            }}
          >
            {fitLabel}
          </d.Button>
        )}
        <d.Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            openAddCredits({ initialTab: "purchase", ...addCreditsOffer, suggestFirstDeployment: false });
            dismiss();
          }}
        >
          Add credits
        </d.Button>
      </>
    );
  }

  function removeGpus(services: ServiceType[]) {
    services.forEach((service, index) => {
      if (!service.profile.hasGpu) return;
      setValue(`services.${index}.profile.hasGpu`, false, FITTED_FIELD_OPTIONS);
      setValue(`services.${index}.profile.gpu`, 0, FITTED_FIELD_OPTIONS);
    });
    analyticsService.track("configure_trial_gpu_removed", { category: "deployments" });
  }

  function offerWaysPastLockedGpus(): RenderBlockActions {
    return dismiss => (
      <>
        <d.Button
          type="button"
          size="sm"
          onClick={() => {
            openAddCredits({ initialTab: "purchase", ...LOCKED_GPU_OFFER, suggestFirstDeployment: false });
            dismiss();
          }}
        >
          Add credits
        </d.Button>
        <d.Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            removeGpus(getValues().services);
            dismiss();
          }}
        >
          Remove GPU
        </d.Button>
      </>
    );
  }

  function findTrialBlocks(values: SdlBuilderFormValuesType): SubmitBlock[] {
    if (isGpuLocked && requestsAnyGpu(values)) {
      return [{ reason: "trial_gpu", message: LOCKED_GPU_MESSAGE, renderActions: offerWaysPastLockedGpus() }];
    }

    const { services } = values;
    const gpuMessages = describeTrialGpuBlocks(
      services,
      freeTrialGpus?.map(gpu => nameTrialGpu(gpu, gpuCatalog)),
      trialBlockedGpuModels
    );
    const size = measureDeploymentSize(services);
    const exceededLimit = trialResourceLimit && exceedsTrialResourceLimit(size, trialResourceLimit) ? trialResourceLimit : undefined;
    const sizeMessages = exceededLimit
      ? [`This deployment requests ${describeDeploymentSize(size)}. Free trial deployments are limited to ${describeTrialResourceLimit(exceededLimit)}.`]
      : [];
    const renderActions = offerWaysPastTrialBlocks(services, { isGpuBlocked: gpuMessages.length > 0, exceededLimit });
    return [
      ...gpuMessages.map(message => ({ reason: "trial_gpu" as const, message, renderActions })),
      ...sizeMessages.map(message => ({ reason: "trial_size_limit" as const, message, renderActions }))
    ];
  }

  return handleSubmit(
    values => {
      const sdl = d.generateSdl(values, { sealSecrets: true });
      const secrets = d.resolveSdlSecrets(values, { sealSecrets: true, heldNames: inheritedSecrets?.names });
      const blocks: SubmitBlock[] = [
        ...d.validateGeneratedSdl(sdl).map(message => ({ reason: "sdl_invalid" as const, message })),
        ...secrets.unresolved.map(secret => ({ reason: "unresolved_secret" as const, message: unresolvedSecretMessage(secret) })),
        ...findTrialBlocks(values)
      ];
      if (blocks.length > 0) {
        refuseSubmit(
          blocks.map(block => block.reason),
          blocks.map(block => block.message),
          { renderActions: blocks.find(block => block.renderActions)?.renderActions }
        );
        return;
      }
      flow.actions.requestQuotes(sdl, {
        name: deploymentName,
        screening: {
          placementCount: values.placements.length,
          providerCount: countScreenedProviders(sdl, values.placements),
          notBiddingProviderCount: countNotBiddingProviders(sdl, values.placements)
        },
        secrets: secrets.values,
        ...(inheritedSecrets ? { inheritSecretsFrom: inheritedSecrets.sourceDseq } : {})
      });
    },
    errors => {
      refuseSubmit(["invalid_field"], listInvalidFieldMessages(getValues(), errors), { invalidFields: listInvalidFieldPaths(errors) });
      onInvalid?.(errors);
    }
  );
}

function nameTrialFit(gpuToSwitchTo: string | undefined, isOverSizeLimit: boolean): string {
  if (gpuToSwitchTo) return isOverSizeLimit ? `Switch to ${gpuToSwitchTo} and resize` : `Switch to ${gpuToSwitchTo}`;
  return isOverSizeLimit ? "Fit to free trial" : "Remove excluded GPUs";
}

function describeAppliedTrialFit(fittedServices: ServiceType[], { isResized, hasMovedGpuModels }: { isResized: boolean; hasMovedGpuModels: boolean }): string {
  if (!isResized) return ONLY_TRIAL_GPUS_NOTE;
  const sizeNote = `This deployment now requests ${describeDeploymentSize(measureDeploymentSize(fittedServices))}.`;
  return hasMovedGpuModels ? `${sizeNote} ${ONLY_TRIAL_GPUS_NOTE}` : sizeNote;
}

function nameAppliedGpuFit(gpuSwitchedTo: string | undefined): string {
  return gpuSwitchedTo ? `Switched to ${gpuSwitchedTo}` : "Removed excluded GPUs";
}
