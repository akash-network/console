import type { FC, ReactNode, RefObject } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { FieldErrors } from "react-hook-form";
import { useFormContext, useFormState, useWatch } from "react-hook-form";
import { AnimatePresence, motion, MotionConfig } from "framer-motion";

import type { QuoteRequestSource } from "@src/components/gpu-requests/gpuQuoteDraft/gpuQuoteCatalog";
import { GpuQuoteRequestFlow } from "@src/components/gpu-requests/GpuQuoteRequestFlow/GpuQuoteRequestFlow";
import { useReservedProviderPick } from "@src/components/reservations/ReservationDeployContext";
import { ReservationProvidersPane } from "@src/components/reservations/ReservationProvidersPane";
import { ReservationUnavailableNotice } from "@src/components/reservations/ReservationUnavailableNotice";
import { isLogCollectorService } from "@src/components/sdl/LogCollectorControl/LogCollectorControl";
import { useServices } from "@src/context/ServicesProvider";
import { useGpuModels } from "@src/queries/useGpuQuery";
import { useHasPlacementWithoutProviders, useScreenedProviders } from "@src/queries/useScreenedProviders";
import type { PlacementType, SdlBuilderFormValuesType, ServiceType } from "@src/types";
import { lacksRequiredSshKey } from "@src/utils/sdl/sshKey";
import { HELLO_WORLD_IMAGE } from "@src/utils/templates";
import { AvailabilityPane } from "../AvailabilityPane/AvailabilityPane";
import { notifiableGpuOf } from "../AvailabilityPane/gpuAvailability/gpuAvailability";
import { ConfigureEditor } from "../ConfigureEditor/ConfigureEditor";
import { ResetConfigurationButton } from "../ConfigureEditor/ResetConfigurationButton/ResetConfigurationButton";
import { deployCtaState } from "../deployCtaState/deployCtaState";
import { describeQuotePrefill } from "../HardwareRequestDialog/currentConfiguration";
import type { ImageFieldCue } from "../ImageFieldCueProvider/ImageFieldCueProvider";
import { ImageFieldCueProvider } from "../ImageFieldCueProvider/ImageFieldCueProvider";
import type { ImportedDeploymentState } from "../importDeploymentState/importDeploymentState";
import { MarketplacePane } from "../MarketplacePane/MarketplacePane";
import { SaveAsTemplateButton } from "../SaveAsTemplateButton/SaveAsTemplateButton";
import { SdlImportExport } from "../SdlImportExport/SdlImportExport";
import { SdlPreviewPane } from "../SdlPreviewPane/SdlPreviewPane";
import { useSdlPreviewPanel } from "../SdlPreviewPane/useSdlPreviewPanel";
import { firstInvalidServiceId, serviceIdOfPlacement } from "../serviceSelection/serviceSelection";
import { UnhostableConfigurationProvider } from "../UnhostableConfigurationProvider/UnhostableConfigurationProvider";
import { useConfigurationStatus } from "../useConfigurationStatus/useConfigurationStatus";
import { useDeploymentCost } from "../useDeploymentCost/useDeploymentCost";
import type { DeploymentIntent } from "../useDeploymentFlow/deploymentIntent";
import type { DeploymentFlow } from "../useDeploymentFlow/useDeploymentFlow";
import { useQuoteExpiry } from "../useQuoteExpiry/useQuoteExpiry";
import { useRequestQuotes } from "../useRequestQuotes/useRequestQuotes";
import { useRetryDeploy } from "../useRetryDeploy/useRetryDeploy";
import { BackgroundCloseToast } from "./BackgroundCloseToast/BackgroundCloseToast";
import { BidWindowToast } from "./BidWindowToast/BidWindowToast";
import { ConfigureWorkspaceHeader } from "./ConfigureWorkspaceHeader/ConfigureWorkspaceHeader";
import { DeploymentCostBar } from "./DeploymentCostBar/DeploymentCostBar";
import { LeaveConfigureButton } from "./LeaveConfigureButton/LeaveConfigureButton";
import { LockedDeploymentRail } from "./LockedDeploymentRail/LockedDeploymentRail";
import { NoBidsNotice } from "./NoBidsNotice/NoBidsNotice";
import { PlacementProviderChips } from "./PlacementProviderChips/PlacementProviderChips";
import { ProvidersSheetBar } from "./ProvidersSheetBar/ProvidersSheetBar";
import type { SshKeyStepSource } from "./SshKeyStepDialog/SshKeyStepDialog";
import { SSH_KEY_REQUIRED_REASON, SshKeyStepDialog } from "./SshKeyStepDialog/SshKeyStepDialog";

export const DEPENDENCIES = {
  LeaveConfigureButton,
  ConfigureWorkspaceHeader,
  ConfigureEditor,
  AvailabilityPane,
  ReservationProvidersPane,
  ReservationUnavailableNotice,
  MarketplacePane,
  LockedDeploymentRail,
  PlacementProviderChips,
  ProvidersSheetBar,
  DeploymentCostBar,
  BidWindowToast,
  BackgroundCloseToast,
  NoBidsNotice,
  SdlImportExport,
  SaveAsTemplateButton,
  ResetConfigurationButton,
  SdlPreviewPane,
  GpuQuoteRequestFlow,
  SshKeyStepDialog,
  useSdlPreviewPanel,
  useGpuModels,
  useQuoteExpiry,
  useDeploymentCost,
  useRequestQuotes,
  useRetryDeploy,
  useConfigurationStatus,
  useScreenedProviders,
  useHasPlacementWithoutProviders,
  useReservedProviderPick,
  useServices
};

const PANEL_TRANSITION = { duration: 0.3, ease: "easeOut" } as const;

type View = "configure" | "pick";

type ComputeRequestSource = "footer" | "no_fit_notice" | "trial_gpu_prompt" | "no_bids_notice" | "not_bidding_notice";

const QUOTE_SOURCE_OF: Record<ComputeRequestSource, QuoteRequestSource> = {
  footer: "configure_reserve",
  no_fit_notice: "no_fit",
  trial_gpu_prompt: "no_fit",
  no_bids_notice: "no_bids",
  not_bidding_notice: "no_bids"
};

type SshKeyStep = { source: SshKeyStepSource; serviceIndex: number };

type Props = {
  intent: DeploymentIntent;
  flow: DeploymentFlow;
  sdl: string;
  previewSdl: string;
  selectedServiceId: string;
  selectedPlacement: PlacementType;
  onSelectService: (serviceId: string) => void;
  onSelectProvider: (placementId: string, bidId: string) => void;
  deploymentName: string;
  typedDeploymentName: string;
  onDeploymentNameChange: (value: string) => void;
  onDeploy: () => void;
  allPlacementsHaveBids: boolean;
  onImport: (state: ImportedDeploymentState) => void;
  onReset: () => void;
  onDiscard: () => void;
  editorHeader?: ReactNode;
  /** Holds the provider choice, the deploy and the retry back while set and shows why; a click then reports the attempt through `onBlockedAttempt`. */
  blockedReason?: string;
  onBlockedAttempt?: () => void;
  dependencies?: typeof DEPENDENCIES;
};

/** The view follows the flow phase alone, so resuming a deployment, the no-bid timeout and Edit all land on the right panels. */
export const ConfigureWorkspace: FC<Props> = ({
  intent,
  flow,
  sdl,
  previewSdl,
  selectedServiceId,
  selectedPlacement,
  onSelectService,
  onSelectProvider,
  deploymentName,
  typedDeploymentName,
  onDeploymentNameChange,
  onDeploy,
  allPlacementsHaveBids,
  onImport,
  onReset,
  onDiscard,
  editorHeader,
  blockedReason,
  onBlockedAttempt,
  dependencies: d = DEPENDENCIES
}) => {
  const { control, getValues } = useFormContext<SdlBuilderFormValuesType>();
  const { isSubmitting } = useFormState({ control });
  const placements = useWatch({ control, name: "placements" });
  const services = useWatch({ control, name: "services" });
  const { analyticsService } = d.useServices();
  const status = d.useConfigurationStatus();
  const sdlPreview = d.useSdlPreviewPanel();
  const expiry = d.useQuoteExpiry({ dseq: flow.dseq, enabled: flow.phase === "quoting" });
  const cost = d.useDeploymentCost({ dseq: flow.dseq, sdl, placements, selections: flow.selections });
  const retryDeploy = d.useRetryDeploy({ flow });
  const requestQuotes = d.useRequestQuotes({ flow, deploymentName: typedDeploymentName, onInvalid: revealFirstInvalidService });
  const { data: gpuCatalog } = d.useGpuModels();
  const reservedProviderPick = d.useReservedProviderPick();
  const hasPlacementWithoutProviders = d.useHasPlacementWithoutProviders(sdl, placements);
  const isReservedProviderMissing = !!reservedProviderPick && !reservedProviderPick.picked;
  const isChooseProviderDisabled = isSubmitting || hasPlacementWithoutProviders || isReservedProviderMissing;
  const noBidsGpu = placements.map(placement => notifiableGpuOf(services, placement.id)).find(gpu => gpu !== null) ?? null;
  const [quoteSource, setQuoteSource] = useState<QuoteRequestSource | null>(null);
  const [isProvidersSheetOpen, setIsProvidersSheetOpen] = useState(false);
  const [sshKeyStep, setSshKeyStep] = useState<SshKeyStep | null>(() => (flow.phase === "configuring" ? sshKeyStepFor("setup", getValues("services")) : null));
  const [hasDeclinedSshKeyStep, setHasDeclinedSshKeyStep] = useState(false);
  const [imageFieldCue, setImageFieldCue] = useState(() => arrivalImageFieldCue(getValues("services"), selectedServiceId));
  const imageFieldCueContext = useMemo(() => ({ cue: imageFieldCue, onCueFollowed: () => setImageFieldCue(null) }), [imageFieldCue]);
  const recommendedBidIds = useMemo(
    () => [...flow.recommendedBidIds, ...Object.values(flow.recommendedPicks)],
    [flow.recommendedBidIds, flow.recommendedPicks]
  );
  const isHeldForSshKey = !blockedReason && hasDeclinedSshKeyStep && services.some(lacksRequiredSshKey);
  const chooseProviderBlockedReason = isHeldForSshKey ? SSH_KEY_REQUIRED_REASON : blockedReason;
  const chooseProviderBlockedAction = isHeldForSshKey ? { label: "Add SSH key", onClick: addSshKeyFromBlockedNotice } : undefined;
  const panelsRef = useRef<HTMLDivElement>(null);
  const isEditable = flow.phase === "configuring" || flow.phase === "error";
  const view: View = isEditable ? "configure" : "pick";
  const announcement = useViewChangeFocus(view, panelsRef);
  const isReady = placements.length > 0 && placements.every(placement => status.placementStatus(placement.id) === "complete");
  const ctaState = deployCtaState({
    phase: flow.phase,
    allPlacementsHaveBids,
    allPlacementsSelected: placements.length > 0 && placements.every(placement => !!flow.selections[placement.id]),
    hasDeployError: !!flow.deployError,
    quotesExpired: !!expiry?.isExpired,
    hasOpenBids: !!cost,
    noBidsReceived: flow.noBidsReceived
  });

  function revealFirstInvalidService(errors: FieldErrors<SdlBuilderFormValuesType>) {
    const values = getValues();
    const serviceId = firstInvalidServiceId(values, errors);
    if (!serviceId) return;
    onSelectService(serviceId);
    const serviceIndex = values.services.findIndex(service => service.id === serviceId);
    if (errors.services?.[serviceIndex]?.image) setImageFieldCue({ serviceId, reason: "refused_submit" });
  }

  function chooseProvider() {
    setIsProvidersSheetOpen(false);
    if (blockedReason) {
      onBlockedAttempt?.();
      return;
    }
    analyticsService.track("configure_choose_provider_clicked", {
      category: "deployments",
      usesExampleImage: getValues("services").some(service => service.image === HELLO_WORLD_IMAGE)
    });
    const missingKeyStep = sshKeyStepFor("choose_provider", getValues("services"));
    if (!missingKeyStep) {
      void requestQuotes();
      return;
    }
    if (hasDeclinedSshKeyStep) {
      analyticsService.track("configure_choose_provider_blocked", { category: "deployments", reasons: ["ssh_key_missing"] });
      return;
    }
    setSshKeyStep(missingKeyStep);
  }

  function addSshKeyFromBlockedNotice() {
    setIsProvidersSheetOpen(false);
    setSshKeyStep(sshKeyStepFor("blocked_notice", getValues("services")));
  }

  function continueAfterSshKey() {
    setSshKeyStep(null);
    if (sshKeyStep?.source !== "setup" && !isChooseProviderDisabled) void requestQuotes();
  }

  function dismissSshKeyStep() {
    if (sshKeyStep?.source !== "setup") setHasDeclinedSshKeyStep(true);
    setSshKeyStep(null);
  }

  function requestCompute(source: ComputeRequestSource) {
    setIsProvidersSheetOpen(false);
    analyticsService.track("configure_request_compute_clicked", { category: "deployments", source });
    setQuoteSource(QUOTE_SOURCE_OF[source]);
  }

  function editConfiguration() {
    analyticsService.track("configure_edit_clicked", { category: "deployments" });
    flow.actions.cancelAndEdit();
  }

  function pickForPlacement(placementId: string) {
    const serviceId = serviceIdOfPlacement(
      getValues("services"),
      placements.find(placement => placement.id === placementId)
    );
    if (serviceId) onSelectService(serviceId);
  }

  const availabilityPane = reservedProviderPick ? (
    <d.ReservationProvidersPane
      pick={reservedProviderPick}
      isReady={isReady}
      isDeployDisabled={isChooseProviderDisabled}
      onDeploy={chooseProvider}
      blockedReason={chooseProviderBlockedReason}
      blockedAction={chooseProviderBlockedAction}
    />
  ) : (
    <d.AvailabilityPane
      sdl={sdl}
      placement={selectedPlacement}
      placementCount={placements.length}
      isReady={isReady}
      isSubmitting={isSubmitting}
      hasPlacementWithoutProviders={hasPlacementWithoutProviders}
      onChooseProvider={chooseProvider}
      onRequestCompute={() => requestCompute("footer")}
      onRequestComputeForUnlikelyBids={() => requestCompute("not_bidding_notice")}
      onRequestComputeForNoFit={() => requestCompute("no_fit_notice")}
      blockedReason={chooseProviderBlockedReason}
      blockedAction={chooseProviderBlockedAction}
    />
  );

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="px-6 pt-6">
        <d.ConfigureWorkspaceHeader
          backButton={
            <d.LeaveConfigureButton
              intent={intent}
              needsConfirmation={(!isEditable && !flow.isCreatingInBackground) || !!flow.pendingClose}
              isLeaseInFlight={flow.isLeaseInFlight}
              deploymentName={deploymentName}
              serviceCount={services.filter(service => !isLogCollectorService(service)).length}
              placementCount={placements.length}
              hasBids={flow.bids.length > 0}
              canEditInstead={view === "pick"}
              onDiscard={onDiscard}
            />
          }
          ctaState={ctaState}
          onDeploy={onDeploy}
          onRetry={retryDeploy}
          onCloseAndEdit={flow.actions.cancelAndEdit}
          blockedReason={blockedReason}
          onBlockedAttempt={onBlockedAttempt}
        />
        <d.ReservationUnavailableNotice className="mt-4" />
      </div>
      {placements.map(placement => (
        <PlacementScreening key={placement.id} sdl={sdl} placement={placement} isEnabled={isEditable} useScreenedProviders={d.useScreenedProviders} />
      ))}
      <d.BidWindowToast phase={flow.phase} dseq={flow.dseq} sdl={sdl} placements={placements} expiry={expiry} noBidsReceived={flow.noBidsReceived} />
      {isEditable && flow.pendingClose && <d.BackgroundCloseToast pendingClose={flow.pendingClose} onRetry={flow.actions.retryClose} />}
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
      <div className="relative mt-6 flex flex-1 flex-col border-t border-zinc-300 lg:min-h-0 lg:flex-row lg:overflow-x-auto dark:border-zinc-700">
        <MotionConfig reducedMotion="user" transition={PANEL_TRANSITION}>
          <div ref={panelsRef} className="relative flex flex-1 flex-col overflow-x-clip lg:min-h-0 lg:min-w-[980px] lg:flex-row lg:overflow-hidden">
            <AnimatePresence initial={false} mode="popLayout">
              {view === "pick" ? (
                <motion.div
                  key="rail"
                  data-panel="pick"
                  className="shrink-0 border-b border-zinc-300 lg:h-full lg:w-24 lg:border-b-0 lg:border-r dark:border-zinc-700"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                >
                  <d.LockedDeploymentRail deploymentName={deploymentName} onEdit={editConfiguration} />
                </motion.div>
              ) : (
                <motion.div
                  key="editor"
                  data-panel="configure"
                  className="border-zinc-300 lg:h-full lg:min-w-[560px] lg:flex-1 lg:border-r dark:border-zinc-700"
                  initial={{ opacity: 0, x: -32 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -32 }}
                >
                  <UnhostableConfigurationProvider
                    value={{ isUnhostable: hasPlacementWithoutProviders, onRequestHardware: () => requestCompute("trial_gpu_prompt") }}
                  >
                    <ImageFieldCueProvider value={imageFieldCueContext}>
                      <d.ConfigureEditor
                        selectedServiceId={selectedServiceId}
                        activePlacementId={selectedPlacement.id}
                        onSelectService={onSelectService}
                        deploymentName={deploymentName}
                        onDeploymentNameChange={onDeploymentNameChange}
                        header={editorHeader}
                        toolbar={
                          <div className="flex items-center gap-1">
                            <d.SdlImportExport variant="toolbar" sdl={sdl} deploymentName={deploymentName} canImport={isEditable} onImport={onImport} />
                            <d.SaveAsTemplateButton sdl={sdl} deploymentName={deploymentName} disabled={!isEditable} />
                            <d.ResetConfigurationButton disabled={!isEditable} onReset={onReset} />
                          </div>
                        }
                      />
                    </ImageFieldCueProvider>
                  </UnhostableConfigurationProvider>
                </motion.div>
              )}
            </AnimatePresence>
            <AnimatePresence initial={false} mode="popLayout">
              {view === "pick" ? (
                <motion.div
                  key="marketplace"
                  data-panel="pick"
                  className="min-w-0 lg:h-full lg:flex-1"
                  initial={{ opacity: 0, x: "40%" }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: "40%" }}
                >
                  <d.MarketplacePane
                    variant="expanded"
                    chips={
                      <d.PlacementProviderChips
                        dseq={flow.dseq}
                        placements={placements}
                        selections={flow.selections}
                        recommendedBidIds={recommendedBidIds}
                        activePlacementId={selectedPlacement.id}
                        onSelectPlacement={pickForPlacement}
                      />
                    }
                    sdl={sdl}
                    placementName={selectedPlacement.name}
                    regions={selectedPlacement.regions}
                    phase={flow.phase}
                    dseq={flow.dseq}
                    selectedPlacementId={selectedPlacement.id}
                    selectedBidId={flow.selections[selectedPlacement.id]}
                    recommendedBidIds={recommendedBidIds}
                    cheapestRecommendedBidId={flow.recommendedPicks[selectedPlacement.id]}
                    onSelectProvider={onSelectProvider}
                    notice={
                      flow.noBidsReceived ? (
                        <d.NoBidsNotice
                          requestLabel="Request this hardware"
                          dseq={flow.dseq}
                          gpu={noBidsGpu}
                          onRequestCompute={() => requestCompute("no_bids_notice")}
                        />
                      ) : undefined
                    }
                  />
                </motion.div>
              ) : (
                <motion.div
                  key="availability"
                  data-panel="configure"
                  className="hidden lg:block lg:h-full lg:min-w-[420px] lg:flex-1"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                >
                  {availabilityPane}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </MotionConfig>
        <d.SdlPreviewPane sdl={previewSdl} isOpen={sdlPreview.isOpen} onOpen={sdlPreview.open} onClose={sdlPreview.close} />
      </div>
      <div className="sticky bottom-0 z-20 border-t border-zinc-300 bg-background px-4 pb-[calc(0.75rem_+_env(safe-area-inset-bottom))] pt-3 shadow-[0_-10px_24px_-18px_rgba(0,0,0,0.25)] lg:hidden dark:border-zinc-700">
        {ctaState === "request-quotes" ? (
          <d.ProvidersSheetBar
            isSheetOpen={isProvidersSheetOpen}
            onSheetOpenChange={setIsProvidersSheetOpen}
            sheet={availabilityPane}
            isChooseProviderDisabled={isChooseProviderDisabled}
            onChooseProvider={chooseProvider}
            blockedReason={chooseProviderBlockedReason}
            blockedAction={chooseProviderBlockedAction}
          />
        ) : (
          <d.DeploymentCostBar
            ctaState={ctaState}
            cost={cost}
            expiry={expiry}
            onDeploy={onDeploy}
            onRetry={retryDeploy}
            onCloseAndEdit={flow.actions.cancelAndEdit}
            blockedReason={blockedReason}
            onBlockedAttempt={onBlockedAttempt}
          />
        )}
      </div>
      {quoteSource && (
        <d.GpuQuoteRequestFlow
          source={quoteSource}
          configuration={describeQuotePrefill(
            getValues(),
            services.findIndex(service => service.id === selectedServiceId),
            gpuCatalog
          )}
          onClose={() => setQuoteSource(null)}
        />
      )}
      {sshKeyStep && (
        <d.SshKeyStepDialog source={sshKeyStep.source} serviceIndex={sshKeyStep.serviceIndex} onContinue={continueAfterSshKey} onDismiss={dismissSshKeyStep} />
      )}
    </div>
  );
};

/** A deployment that opens without an image starts the user on the one field they have to fill in. */
function arrivalImageFieldCue(services: ServiceType[], selectedServiceId: string): ImageFieldCue | null {
  const opensWithoutImage = services.some(service => service.id === selectedServiceId && !service.image);
  return opensWithoutImage ? { serviceId: selectedServiceId, reason: "arrival" } : null;
}

/** The key the step takes is applied to every service, so it only needs to point at the first one missing it. */
function sshKeyStepFor(source: SshKeyStepSource, services: ServiceType[]): SshKeyStep | null {
  const serviceIndex = services.findIndex(lacksRequiredSshKey);
  return serviceIndex === -1 ? null : { source, serviceIndex };
}

type PlacementScreeningProps = {
  sdl: string;
  placement: PlacementType;
  isEnabled: boolean;
  useScreenedProviders: typeof DEPENDENCIES.useScreenedProviders;
};

/** Screening pauses once bids are requested, so every placement is screened while configuring and its result kept for the picker. */
function PlacementScreening({ sdl, placement, isEnabled, useScreenedProviders }: PlacementScreeningProps) {
  useScreenedProviders({ sdl, placementName: placement.name, regions: placement.regions, enabled: isEnabled });
  return null;
}

/** Focus follows the view only when it sat in the panels that just left, so a keyboard user is never stranded on the page body. */
function useViewChangeFocus(view: View, panelsRef: RefObject<HTMLDivElement>): string {
  const previousView = useRef(view);
  const [announcement, setAnnouncement] = useState("");

  useEffect(
    function followViewChange() {
      if (previousView.current === view) return;
      previousView.current = view;
      setAnnouncement(view === "pick" ? "Pick a provider for each placement." : "Your configuration is unlocked.");

      const panels = panelsRef.current;
      const focused = document.activeElement;
      if (!panels || !(focused === document.body || panels.contains(focused))) return;
      panels.querySelector<HTMLElement>(`[data-panel="${view}"] h2`)?.focus();
    },
    [panelsRef, view]
  );

  return announcement;
}
