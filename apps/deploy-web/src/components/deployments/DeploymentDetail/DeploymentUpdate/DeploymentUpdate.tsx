"use client";
import type { FC, ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { Alert, Button, CustomTooltip, Skeleton } from "@akashnetwork/ui/components";
import { Info } from "lucide-react";

import { importDeploymentState } from "@src/components/deployments/ConfigureDeployment/importDeploymentState/importDeploymentState";
import { ImportSdlDialog } from "@src/components/deployments/ConfigureDeployment/SdlImportExport/ImportSdlDialog";
import { isLogCollectorService } from "@src/components/sdl/LogCollectorControl/LogCollectorControl";
import type { DeploymentDefinition } from "@src/hooks/useDeploymentDefinition/useDeploymentDefinition";
import { useFailedDeploymentUpdate } from "@src/hooks/useFailedDeploymentUpdate/useFailedDeploymentUpdate";
import { useUpdatingDeployments } from "@src/hooks/useUpdatingDeployments/useUpdatingDeployments";
import { zodFormResolver } from "@src/lib/zod/zodFormResolver/zodFormResolver";
import type { SdlBuilderFormValuesType } from "@src/types";
import type { DeploymentDto, LeaseDto } from "@src/types/deployment";
import type { ApiProviderList } from "@src/types/provider";
import { getPlacementName } from "../DeploymentPlacements/placementModel";
import { DeploymentTabHeader } from "../DeploymentTabHeader";
import { DefinitionImport } from "./DefinitionImport";
import type { DeploymentUpdateFormValues } from "./deploymentUpdateFormSchema";
import { deploymentUpdateFormSchemaFor } from "./deploymentUpdateFormSchema";
import { ProtectedVariablesNotice } from "./ProtectedVariablesNotice";
import { UpdatePlacementCard } from "./UpdatePlacementCard";
import { useDeploymentSdlReplace } from "./useDeploymentSdlReplace";
import { useDeploymentUpdateSubmit } from "./useDeploymentUpdateSubmit";

export const DEPENDENCIES = {
  useDeploymentUpdateSubmit,
  useDeploymentSdlReplace,
  useUpdatingDeployments,
  useFailedDeploymentUpdate,
  DefinitionImport,
  ImportSdlDialog
};

const UNAVAILABLE_NOTICE =
  "The console has no up-to-date copy of this deployment's configuration, so it can only be updated as raw SDL here. Once it holds one, this tab shows each service's settings instead.";
const UNREADABLE_NOTICE = "The configuration the console stored could not be read into the form, so it is shown as raw SDL.";
const CLOSED_NOTICE = "This deployment is closed, so its configuration can only be reused in a new deployment.";
const SECRETS_UNREADABLE_NOTICE =
  "The console can no longer read this deployment's stored secrets, so this deployment can't be updated. Redeploy it and enter the secret values again. The current deployment keeps running until you close it.";
const APPLYING_NOTICE = "An update is being applied to this deployment. You'll get a notification when it's done.";
const NOT_APPLIED_NOTICE = "The last update didn't go through, so the deployment isn't running this configuration yet.";
const NOT_APPLIED_FALLBACK_REASON = "Try updating it again.";
const EDIT_SDL_DESCRIPTION =
  "Updating restarts this deployment's services with the edited SDL. Leave each ac-secret:// reference as it is to keep its stored secret. Changing compute resources or replica counts, or adding or removing exposed ports, needs a new deployment.";
const EDIT_SDL_BLOCKED_BY_FORM_HINT = "Update or discard the changes in the form first.";

type DeploymentUpdateSeed =
  | { kind: "resolving" }
  | { kind: "importable"; browserSdl: string | undefined }
  | { kind: "unavailable" }
  | { kind: "unreadable" }
  | { kind: "ready"; values: SdlBuilderFormValuesType; manifestVersion: string; sdl: string };

type ReadySeed = Extract<DeploymentUpdateSeed, { kind: "ready" }>;

/** Held from the moment the editor opens, so an update made elsewhere meanwhile is refused rather than overwritten by edits made to the older SDL. */
type SdlEditorSession = { dseq: string; sdl: string; manifestVersion: string };

/** Only the api's own copy can be patched, since the patch is applied to the document it stores and guarded on the version it recorded. */
function seedOf(definition: DeploymentDefinition): DeploymentUpdateSeed {
  if (definition.source === "resolving") return { kind: "resolving" };
  if (definition.isRecordedByConsole === false) return { kind: "importable", browserSdl: definition.source === "local" ? definition.sdl : undefined };
  if (definition.source !== "api" || !definition.sdl || !definition.manifestVersion) return { kind: "unavailable" };

  try {
    return { kind: "ready", values: importDeploymentState(definition.sdl).values, manifestVersion: definition.manifestVersion, sdl: definition.sdl };
  } catch {
    return { kind: "unreadable" };
  }
}

export interface DeploymentUpdateProps {
  deployment: DeploymentDto;
  leases: LeaseDto[] | null | undefined;
  providers: ApiProviderList[];
  isLoadingLeaseGpus?: boolean;
  definition: DeploymentDefinition;
  onUpdated: () => void;
  onRedeploy?: () => void;
  /** A redeploy that starts without the stored secrets, for when the console can no longer read them. */
  onRedeployWithNewSecrets?: () => void;
  onSaveAsTemplate?: () => void;
  /** The raw editor, still the only way to update a deployment whose configuration the console holds no usable copy of. */
  fallback: ReactNode;
  dependencies?: typeof DEPENDENCIES;
}

export const DeploymentUpdate: FC<DeploymentUpdateProps> = ({
  deployment,
  leases,
  providers,
  isLoadingLeaseGpus,
  definition,
  onUpdated,
  onRedeploy,
  onRedeployWithNewSecrets,
  onSaveAsTemplate,
  fallback,
  dependencies: d = DEPENDENCIES
}) => {
  const seed = useMemo(() => seedOf(definition), [definition]);
  const [baseline, setBaseline] = useState<ReadySeed | null>(seed.kind === "ready" ? seed : null);
  const reloadOverEdits = useRef(false);
  const supersededVersion = useRef<string | undefined>(undefined);
  const [isReloading, setIsReloading] = useState(false);
  const latestSeed = useRef(seed);
  latestSeed.current = seed;
  const heldVersion = useRef(baseline?.manifestVersion);
  heldVersion.current = baseline?.manifestVersion;
  const resolver = useMemo(() => zodFormResolver<DeploymentUpdateFormValues>(deploymentUpdateFormSchemaFor(baseline?.values.services ?? [])), [baseline]);
  const form = useForm<DeploymentUpdateFormValues>({
    defaultValues: baseline?.values,
    mode: "onTouched",
    resolver
  });
  const { isDirty } = form.formState;
  const isApplyingInBackground = d.useUpdatingDeployments().has(deployment.dseq);
  const failedUpdate = d.useFailedDeploymentUpdate(deployment.dseq);
  const [openedSdlEditorSession, setSdlEditorSession] = useState<SdlEditorSession | null>(null);
  const sdlEditorSession = openedSdlEditorSession?.dseq === deployment.dseq ? openedSdlEditorSession : null;
  const sdlReplace = d.useDeploymentSdlReplace({
    dseq: deployment.dseq,
    loadedSdl: sdlEditorSession?.sdl,
    manifestVersion: sdlEditorSession?.manifestVersion,
    onReplaced: function closeTheEditorAndReload() {
      setSdlEditorSession(null);
      onUpdated();
    }
  });
  const { submit, isUpdating, sdlRefusal, secretsUnreadable } = d.useDeploymentUpdateSubmit({
    dseq: deployment.dseq,
    manifestVersion: baseline?.manifestVersion,
    onUpdated: function takeTheLandedUpdateAsTheBaseline(update) {
      supersededVersion.current = baseline?.manifestVersion;
      setBaseline(current => current && { ...current, values: update.values, manifestVersion: update.manifestVersion ?? current.manifestVersion });
      form.reset(update.values);
      onUpdated();
    },
    onDefinitionChanged: function reloadOverTheStaleEdits() {
      const current = latestSeed.current;
      if (current.kind === "ready" && current.manifestVersion !== baseline?.manifestVersion) {
        setBaseline(current);
        form.reset(current.values);
        return;
      }

      reloadOverEdits.current = true;
      setIsReloading(true);
    },
    onDefinitionReloadFailed: function letGoOfTheForm() {
      reloadOverEdits.current = false;
      setIsReloading(false);
    }
  });

  useEffect(
    function reseedFromTheDefinition() {
      const isReloadingOverEdits = reloadOverEdits.current;
      reloadOverEdits.current = false;
      setIsReloading(false);

      if (seed.kind !== "ready" || seed.manifestVersion === supersededVersion.current || seed.manifestVersion === heldVersion.current) return;
      if (form.formState.isDirty && !isReloadingOverEdits) return;

      setBaseline(seed);
      form.reset(seed.values);
    },
    [seed, form]
  );

  if (seed.kind === "importable") {
    return <d.DefinitionImport key={deployment.dseq} deployment={deployment} browserSdl={seed.browserSdl} onImported={onUpdated} />;
  }

  if (seed.kind === "unavailable" || seed.kind === "unreadable") {
    return (
      <div className="flex flex-col gap-4">
        <Alert>{seed.kind === "unreadable" ? UNREADABLE_NOTICE : UNAVAILABLE_NOTICE}</Alert>
        {fallback}
      </div>
    );
  }

  if (seed.kind === "resolving" || !baseline) {
    return (
      <div data-testid="deployment-update-resolving">
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    );
  }

  const isClosed = deployment.state !== "active";
  const visibleServices = baseline.values.services
    .map((service, serviceIndex) => ({ service, serviceIndex }))
    .filter(({ service }) => !isLogCollectorService(service));
  const placementCount = baseline.values.placements.length;
  const isBusy = isUpdating || isApplyingInBackground || sdlReplace.isReplacing;
  const isFormCaughtUp = seed.kind === "ready" && seed.manifestVersion === baseline.manifestVersion;
  const canEditSdl = !isDirty && !isBusy && !isReloading && !secretsUnreadable && isFormCaughtUp;
  const isRetryable = !!failedUpdate && failedUpdate.meta.manifestVersion === baseline.manifestVersion;

  const openTheSdlEditor = () => {
    sdlReplace.clearRefusal();
    setSdlEditorSession({ dseq: deployment.dseq, sdl: seed.sdl, manifestVersion: seed.manifestVersion });
  };

  return (
    <FormProvider {...form}>
      <form onSubmit={form.handleSubmit(values => submit(baseline.values, values, { isRetry: isRetryable }))}>
        <DeploymentTabHeader
          title="Placements"
          actions={
            <span className="whitespace-nowrap text-xs text-muted-foreground">
              {placementCount} {placementCount === 1 ? "placement" : "placements"} · {visibleServices.length}{" "}
              {visibleServices.length === 1 ? "service" : "services"}
            </span>
          }
        >
          <LockedFieldsHint />
        </DeploymentTabHeader>

        <div className="flex flex-col gap-4">
          {!isClosed && <ProtectedVariablesNotice />}

          {baseline.values.placements.map((placement, position) => {
            const lease = leases?.find((candidate, index) => getPlacementName(candidate.group, index) === placement.name);
            return (
              <UpdatePlacementCard
                key={placement.name}
                position={position}
                name={placement.name}
                lease={lease}
                provider={providers.find(candidate => candidate.owner === lease?.provider)}
                services={visibleServices
                  .filter(({ service }) => service.placementId === placement.id)
                  .map(({ service, serviceIndex }) => ({ serviceIndex, title: service.title }))}
                locked={isClosed || isBusy || isReloading}
                isLoadingLeaseGpus={isLoadingLeaseGpus}
              />
            );
          })}

          {isRetryable && !isClosed && (
            <Alert variant="destructive">
              {NOT_APPLIED_NOTICE} {failedUpdate.meta.error?.message ?? NOT_APPLIED_FALLBACK_REASON}
            </Alert>
          )}

          {sdlRefusal && <Alert variant="destructive">{sdlRefusal}</Alert>}

          {secretsUnreadable && !isClosed && (
            <Alert variant="destructive" className="flex flex-wrap items-center justify-between gap-3">
              <span>{SECRETS_UNREADABLE_NOTICE}</span>
              {onRedeployWithNewSecrets && (
                <Button type="button" variant="outline" size="sm" onClick={onRedeployWithNewSecrets}>
                  Redeploy and enter secrets
                </Button>
              )}
            </Alert>
          )}

          <div className="sticky bottom-0 flex flex-wrap items-center justify-end gap-2 border-t bg-muted/95 py-2 backdrop-blur">
            {isClosed ? (
              <>
                <p className="mr-auto text-sm text-muted-foreground">{CLOSED_NOTICE}</p>
                {onSaveAsTemplate && (
                  <Button type="button" variant="outline" size="sm" onClick={onSaveAsTemplate}>
                    Save as template
                  </Button>
                )}
                {onRedeploy && (
                  <Button type="button" size="sm" onClick={onRedeploy}>
                    Redeploy
                  </Button>
                )}
              </>
            ) : (
              <>
                {isApplyingInBackground && <p className="mr-auto text-sm text-muted-foreground">{APPLYING_NOTICE}</p>}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!canEditSdl}
                  title={isDirty ? EDIT_SDL_BLOCKED_BY_FORM_HINT : undefined}
                  onClick={openTheSdlEditor}
                >
                  Edit SDL
                </Button>
                {onSaveAsTemplate && (
                  <Button type="button" variant="outline" size="sm" disabled={isDirty || isBusy} onClick={onSaveAsTemplate}>
                    Save as template
                  </Button>
                )}
                <Button type="button" variant="outline" size="sm" disabled={!isDirty || isBusy || isReloading} onClick={() => form.reset(baseline.values)}>
                  Discard changes
                </Button>
                <Button type="submit" size="sm" disabled={!(isDirty || isRetryable) || isBusy || isReloading || secretsUnreadable}>
                  {isBusy ? "Updating…" : "Update deployment"}
                </Button>
              </>
            )}
          </div>
        </div>
      </form>

      {sdlEditorSession && (
        <d.ImportSdlDialog
          title="Edit this deployment's SDL"
          description={EDIT_SDL_DESCRIPTION}
          initialSdl={sdlEditorSession.sdl}
          applyLabel={sdlReplace.isReplacing ? "Updating…" : "Update deployment"}
          isApplying={sdlReplace.isReplacing}
          refusal={sdlReplace.refusal}
          onClose={() => setSdlEditorSession(null)}
          onImportSdl={sdl => void sdlReplace.replace(sdl)}
        />
      )}
    </FormProvider>
  );
};

const LockedFieldsHint: FC = () => (
  <CustomTooltip
    className="max-w-[min(28rem,calc(100vw-2rem))] p-3"
    title={
      <p className="text-muted-foreground">
        You can update <span className="font-medium text-foreground">image</span>, <span className="font-medium text-foreground">variables & secrets</span>,{" "}
        <span className="font-medium text-foreground">command & args</span>, <span className="font-medium text-foreground">registry credentials</span>, and
        per-port internal/external numbers. Service name, hardware, replicas, and adding/removing exposed ports require a new deployment.
      </p>
    }
  >
    <button type="button" className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
      <Info className="h-3.5 w-3.5" aria-hidden="true" />
      <span className="sr-only sm:not-sr-only">Some fields are locked after deploy</span>
    </button>
  </CustomTooltip>
);
