import type { ReactNode } from "react";
import { useState } from "react";
import { extractApiErrorCode, extractApiErrorMessage, isApiError } from "@akashnetwork/openapi-sdk";
import { Snackbar } from "@akashnetwork/ui/components";
import { useQueryClient } from "@tanstack/react-query";
import { useSnackbar } from "notistack";

import { AddCreditsSnackbarContent } from "@src/components/billing-usage/AddCreditsSnackbarContent/AddCreditsSnackbarContent";
import { useServices } from "@src/context/ServicesProvider";
import { useWallet } from "@src/context/WalletProvider";
import { useMarkActivityOutcomes } from "@src/hooks/useHandledActivityOutcomes/useHandledActivityOutcomes";
import { useBalances } from "@src/queries/useBalancesQuery";
import { importableServicesOf, secretVariableKey } from "@src/utils/sdl/recordableDefinition";
import {
  addCreditsContentOf,
  creditsRefusalOf,
  isStaleProviderVersion,
  STALE_PROVIDER_VERSION_FALLBACK_MESSAGE,
  UPDATE_FAILURE_MESSAGE
} from "@src/utils/updateDeploymentFailure";

export const DEPENDENCIES = {
  Snackbar,
  AddCreditsSnackbarContent,
  useWallet,
  useBalances,
  useSnackbar,
  useQueryClient,
  useMarkActivityOutcomes
};

/** The statuses the api answers when it refuses the document itself, which the editor shows beside the SDL so it can be fixed there. */
const DOCUMENT_REFUSAL_STATUSES = [400, 403, 409, 422];
const DEFINITION_CHANGED_ERROR_CODE = "deployment_definition_changed";
const DEFINITION_CHANGED_MESSAGE =
  "This deployment was updated elsewhere since this SDL was loaded, so nothing was changed. Copy your edits, then close and reopen the editor to start from the current SDL.";
const FALLBACK_REFUSAL_MESSAGE = "The SDL was refused. Check it and try again.";
const ADD_CREDITS_CONTEXT = "deployment_sdl_editor";

export interface DeploymentSdlReplaceInput {
  dseq: string;
  /** The SDL the editor was loaded with, which says which variables hold secrets. */
  loadedSdl: string | undefined;
  /** The version the edited SDL was loaded at, so an update made elsewhere since then is refused rather than overwritten. */
  manifestVersion: string | undefined;
  onReplaced: () => void;
}

/** Names only a variable whose secret reference was edited to a value, since the api seals every variable of a listed name and resolves a kept reference on its own. */
function secretVariableNamesOf(loadedSdl: string | undefined, editedSdl: string): string[] {
  if (!loadedSdl) return [];
  const secretVariables = new Set(
    importableServicesOf(loadedSdl).flatMap(service =>
      service.variables.filter(variable => variable.referenceName !== null).map(variable => secretVariableKey(service.name, variable.key))
    )
  );
  const names = importableServicesOf(editedSdl).flatMap(service =>
    service.variables
      .filter(variable => variable.referenceName === null && secretVariables.has(secretVariableKey(service.name, variable.key)))
      .map(variable => variable.key)
  );
  return [...new Set(names)];
}

function isDefinitionChanged(cause: unknown): boolean {
  return isApiError(cause) && extractApiErrorCode(cause) === DEFINITION_CHANGED_ERROR_CODE;
}

function isDocumentRefusal(cause: unknown): boolean {
  return isApiError(cause) && DOCUMENT_REFUSAL_STATUSES.includes(cause.status);
}

/** Replaces the whole SDL a deployment runs, keeping every stored secret the edited SDL still references. */
export function useDeploymentSdlReplace({ dseq, loadedSdl, manifestVersion, onReplaced }: DeploymentSdlReplaceInput, d = DEPENDENCIES) {
  const { api, analyticsService } = useServices();
  const { address } = d.useWallet();
  const { refetch: refetchBalances } = d.useBalances(address);
  const { enqueueSnackbar } = d.useSnackbar();
  const queryClient = d.useQueryClient();
  const { forgetEarlierOutcomes, markOutcomeHandled } = d.useMarkActivityOutcomes();
  const replaceDefinition = api.v1.updateDeploymentDefinition.useMutation();
  const [isReplacing, setIsReplacing] = useState(false);
  const [refusal, setRefusal] = useState<ReactNode>(null);

  function refetchDefinition() {
    queryClient.invalidateQueries({ queryKey: api.v1.getDeployment.getKey({ dseq }) });
  }

  /** Marks the outcome only once the api answered, and leaves an update handed to the background for the activity host to announce. */
  async function send(sdl: string) {
    forgetEarlierOutcomes("deployment_update", dseq);
    try {
      const secretEnv = secretVariableNamesOf(loadedSdl, sdl);
      const response = await replaceDefinition.mutateAsync({ dseq, async: "true", data: { sdl, secretEnv, ifManifestVersion: manifestVersion } });
      if (!("activityId" in response.data)) markOutcomeHandled("deployment_update", dseq, "succeeded");
      return response;
    } catch (cause) {
      markOutcomeHandled("deployment_update", dseq, "failed");
      throw cause;
    }
  }

  /** Awaited rather than given per-call callbacks, which react-query drops once the dialog unmounts mid-update. */
  async function replace(sdl: string) {
    setRefusal(null);
    setIsReplacing(true);

    let response: Awaited<ReturnType<typeof send>>;
    try {
      response = await send(sdl);
    } catch (cause) {
      setIsReplacing(false);
      reportFailure(cause);
      return;
    }

    if ("activityId" in response.data) {
      await queryClient.invalidateQueries({ queryKey: api.v1.listActivities.getKey() });
    } else {
      analyticsService.track("successful_tx", { category: "transactions", label: "Successful transaction" });
      refetchBalances();
      enqueueSnackbar(<d.Snackbar title="Deployment updated" subTitle="The new configuration is being applied to your deployment." iconVariant="success" />, {
        variant: "success"
      });
    }

    setIsReplacing(false);
    refetchDefinition();
    analyticsService.track("update_deployment", { category: "deployments", label: "Update deployment from SDL" });
    onReplaced();
  }

  function reportFailure(cause: unknown) {
    if (isDefinitionChanged(cause)) {
      refetchDefinition();
      setRefusal(DEFINITION_CHANGED_MESSAGE);
      return;
    }

    refetchBalances();
    if (isStaleProviderVersion(cause)) {
      reportUpdateTheProviderHasYetToApply(cause);
      return;
    }

    const creditsRefusal = creditsRefusalOf(cause);
    if (creditsRefusal !== null) {
      offerCreditsInTheEditor(creditsRefusal);
      return;
    }

    if (isDocumentRefusal(cause)) {
      setRefusal(extractApiErrorMessage(cause) ?? FALLBACK_REFUSAL_MESSAGE);
      return;
    }

    analyticsService.track("failed_tx", { category: "transactions", label: "Failed transaction" });
    enqueueSnackbar(<d.Snackbar title="Error" subTitle={extractApiErrorMessage(cause) ?? UPDATE_FAILURE_MESSAGE} iconVariant="error" />, {
      variant: "error",
      autoHideDuration: null
    });
  }

  /** The api already recorded this SDL, so the tab takes it up even though the provider has yet to run it. */
  function reportUpdateTheProviderHasYetToApply(cause: unknown) {
    refetchDefinition();
    enqueueSnackbar(
      <d.Snackbar
        title={`Update to deployment ${dseq} not applied yet`}
        subTitle={extractApiErrorMessage(cause) ?? STALE_PROVIDER_VERSION_FALLBACK_MESSAGE}
        iconVariant="warning"
      />,
      { variant: "warning", autoHideDuration: null }
    );
    onReplaced();
  }

  /** Offered inside the editor, since a click on a snackbar outside it would dismiss the editor and lose the edits. */
  function offerCreditsInTheEditor(creditsRefusal: string) {
    const { title, message } = addCreditsContentOf(creditsRefusal);
    setRefusal(
      <>
        <p className="font-medium">{title}</p>
        <d.AddCreditsSnackbarContent message={message} context={ADD_CREDITS_CONTEXT} />
      </>
    );
  }

  return { replace, isReplacing, refusal, clearRefusal: () => setRefusal(null) };
}
