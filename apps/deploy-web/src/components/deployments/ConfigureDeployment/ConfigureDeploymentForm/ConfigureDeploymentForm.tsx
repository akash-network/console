"use client";
import type { FC } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FormProvider, useForm, useWatch } from "react-hook-form";
import { Snackbar } from "@akashnetwork/ui/components";
import { zodResolver } from "@hookform/resolvers/zod";
import { NextSeo } from "next-seo";
import { useSnackbar } from "notistack";

import Layout from "@src/components/layout/Layout";
import { ConfigureDeployTargetChip } from "@src/components/projects/ConfigureDeployTargetChip/ConfigureDeployTargetChip";
import { ProjectBudgetRefusal } from "@src/components/projects/ProjectBudgetRefusal/ProjectBudgetRefusal";
import { useActiveOrganization } from "@src/context/OrganizationProvider/OrganizationProvider";
import { useServices } from "@src/context/ServicesProvider";
import { useWallet } from "@src/context/WalletProvider";
import { useAddCredits } from "@src/hooks/useAddCredits";
import { useFlag } from "@src/hooks/useFlag";
import { useWalletBalance } from "@src/hooks/useWalletBalance";
import { useDeploymentFundingConfigQuery } from "@src/queries/useDeploymentFundingConfigQuery";
import { usePlacementsWithBids } from "@src/queries/usePlacementsWithBids";
import type { SdlBuilderFormValuesType } from "@src/types";
import { SdlBuilderFormValuesSchema } from "@src/types";
import type { TemplateAskedValue, TemplateSource } from "@src/types/marketplace-template";
import { parseBidId } from "@src/utils/bids/bidId";
import { getPlacementGseq } from "@src/utils/sdl/placementGseq";
import { severalRegionPicksOf } from "@src/utils/sdl/placementRegions";
import { resolveSdlSecrets, secretReferenceNamesIn } from "@src/utils/sdl/sdlSecrets";
import { usePublishConfigureForm } from "../assistantConfigureForm/usePublishConfigureForm";
import { ConfigureDeploymentBackButton } from "../ConfigureDeploymentBackButton/ConfigureDeploymentBackButton";
import { ConfigureDeploymentHeader } from "../ConfigureDeploymentHeader/ConfigureDeploymentHeader";
import { ConfigureDeploymentPanes } from "../ConfigureDeploymentPanes/ConfigureDeploymentPanes";
import type { InitialState } from "../configureFormState/configureFormState";
import { draftableSdlOf, getInitialState, regenerateSdl, sdlOfImportedState } from "../configureFormState/configureFormState";
import { ConfigureWorkspace } from "../ConfigureWorkspace/ConfigureWorkspace";
import { DeployProgressOverlay } from "../DeployProgressOverlay/DeployProgressOverlay";
import { TOP_UP_PENDING_MESSAGE } from "../depositShortfall/depositShortfall";
import type { ImportedDeploymentState } from "../importDeploymentState/importDeploymentState";
import type { InheritedSecrets } from "../InheritedSecretsProvider/InheritedSecretsProvider";
import { InheritedSecretsProvider } from "../InheritedSecretsProvider/InheritedSecretsProvider";
import { NeedsFundsAlert } from "../NeedsFundsAlert/NeedsFundsAlert";
import type { NeedsFundsVariant } from "../needsFundsVariant/needsFundsVariant";
import { canRetryRefusedDeploy, isHeldForTrialCredit, needsFundsVariantOf } from "../needsFundsVariant/needsFundsVariant";
import { PlacementManagerProvider } from "../PlacementManagerProvider/PlacementManagerProvider";
import { ReviewAndDeployModal } from "../ReviewAndDeployModal/ReviewAndDeployModal";
import type { FundingImpactState } from "../ReviewAndDeployModal/useFundingImpact";
import { SdlImportChangesBanner } from "../SdlImportChangesBanner/SdlImportChangesBanner";
import { SdlImportExport } from "../SdlImportExport/SdlImportExport";
import { firstBidReadyServiceId, nextSelectedServiceId, nextUndoneServiceId, resolveSelectedPlacement } from "../serviceSelection/serviceSelection";
import { blockedReasonOf, withUnsetYesNoAsNo } from "../templateVariables/askedValueAnswers";
import { TemplateVariablesCard } from "../templateVariables/TemplateVariablesCard/TemplateVariablesCard";
import { useConfigureDraft } from "../useConfigureDraft/useConfigureDraft";
import type { DeploymentIntent } from "../useDeploymentFlow/deploymentIntent";
import type { DeploymentFlow, FlowError, FlowErrorKind } from "../useDeploymentFlow/useDeploymentFlow";
import { NO_PROVIDERS_MESSAGE } from "../useDeploymentFlow/useDeploymentFlow";
import { useDeploymentName } from "../useDeploymentName/useDeploymentName";
import { useForceSshForVmServices } from "../useForceSshForVmServices/useForceSshForVmServices";
import { useResumeAfterCredits } from "../useResumeAfterCredits/useResumeAfterCredits";
import { useSyncLogCollectors } from "../useSyncLogCollectors/useSyncLogCollectors";

export const DEPENDENCIES = {
  NeedsFundsAlert,
  ProjectBudgetRefusal,
  Layout,
  NextSeo,
  ConfigureDeploymentBackButton,
  ConfigureDeploymentHeader,
  ConfigureDeployTargetChip,
  ConfigureDeploymentPanes,
  ConfigureWorkspace,
  ReviewAndDeployModal,
  DeployProgressOverlay,
  SdlImportExport,
  SdlImportChangesBanner,
  useConfigureDraft,
  useDeploymentName,
  usePlacementsWithBids,
  useServices,
  useSnackbar,
  useFlag,
  useActiveOrganization,
  usePublishConfigureForm,
  useAddCredits,
  useWallet,
  useWalletBalance,
  useDeploymentFundingConfigQuery,
  Snackbar
};

/** Long enough to read the reason and act on it; the default duration dismisses before either. */
const REFUSAL_TOAST_DURATION_MS = 10000;

const NEEDS_FUNDS_CONTEXT = "configure_quotes_needs_funds";
const HELD_FOR_CREDIT_REASON = "Add credits to deploy";

const NO_ASKED_VALUES: TemplateAskedValue[] = [];

/** Delay between a form edit and updating the debounced SDL preview. */
const SDL_SYNC_DEBOUNCE_MS = 300;

type Props = {
  initialSdl?: string;
  initialName?: string;
  intent: DeploymentIntent;
  templateSource?: TemplateSource;
  /** The shared base flow, created once by the `DeploymentFlowProvider`; this form drives it via the header/panes. */
  flow: DeploymentFlow;
  dependencies?: typeof DEPENDENCIES;
};

export const ConfigureDeploymentForm: FC<Props> = ({ initialSdl, initialName, intent, templateSource, flow, dependencies: d = DEPENDENCIES }) => {
  const isTwoPanelEnabled = d.useFlag("ui_configure_two_panel");
  /** Unleash can flip a flag mid-session, and swapping the layout under someone configuring would lose their place. */
  const [isTwoPanel] = useState(isTwoPanelEnabled);
  const draft = d.useConfigureDraft(intent);
  const askedValues = templateSource?.version.askedValues ?? NO_ASKED_VALUES;
  const [initialState] = useState(() => withUnsetYesNoAnswered(getInitialState(initialSdl, intent, draft.persistedPlacementRegions), askedValues));
  const [liveSdl, setLiveSdl] = useState(initialState.sdl);
  const [previewSdl, setPreviewSdl] = useState(initialState.sdl);
  const [selectedServiceId, setSelectedServiceId] = useState<string>(initialState.selectedServiceId);
  const [importChanges, setImportChanges] = useState(initialState.changes);
  /**
   * The last service the user actually had selected. A removal briefly blurs the selection to "" (so the
   * ConfigurationPane cards unmount and can't resurrect a deleted service); this lets the reselect below
   * restore that service if it survived, instead of jumping to the first one.
   */
  const lastSelectedServiceId = useRef(selectedServiceId);
  /** A draft save still pending when the user discards would otherwise write the cleared draft back. */
  const isDiscardingRef = useRef(false);
  const { enqueueSnackbar, closeSnackbar } = d.useSnackbar();
  const { analyticsService } = d.useServices();
  const { activeOrganization, projectsEnabled } = d.useActiveOrganization();
  const organizationRole = activeOrganization?.role;
  /** A restored draft's working SDL already holds the user's edits, so the SDL a reset restores is read back from the draft instead. */
  const [startingSdl] = useState(() => (draft.persistedSdl === undefined ? initialSdl : draft.persistedStartingSdl));
  const [inheritedSecrets, setInheritedSecrets] = useState<InheritedSecrets | null>(() => inheritedSecretsOf(draft.persistedInheritSecretsFrom, initialSdl));
  const { name: deploymentName, typedName: typedDeploymentName, setName: setDeploymentName } = d.useDeploymentName({ initialName, dseq: flow.dseq });
  const [runtimeLimitHours, setRuntimeLimitHours] = useState<number | undefined>(() => draft.persistedRuntimeLimitHours);
  const form = useForm<SdlBuilderFormValuesType>({
    defaultValues: initialState.values,
    mode: "onTouched",
    reValidateMode: "onChange",
    resolver: zodResolver(SdlBuilderFormValuesSchema)
  });
  const services = useWatch({ control: form.control, name: "services" });
  const placements = useWatch({ control: form.control, name: "placements" });
  const placementRegionPicks = useMemo(() => severalRegionPicksOf(placements), [placements]);
  const draftableStartingSdl = useMemo(() => startingSdl && draftableSdlOf(startingSdl, services), [startingSdl, services]);
  const selectedPlacement = resolveSelectedPlacement(services, placements, selectedServiceId || lastSelectedServiceId.current);
  const lastSelectedPlacementId = useRef(selectedPlacement.id);
  const isDeploymentCreated = !!flow.dseq;
  const variablesBlockedReason = useMemo(
    () => blockedReasonOf({ services }, askedValues, { isDeploymentCreated }),
    [services, askedValues, isDeploymentCreated]
  );
  const [blockedVariableAttempts, setBlockedVariableAttempts] = useState(0);
  const revealVariableIssues = useCallback(() => setBlockedVariableAttempts(attempts => attempts + 1), []);
  useSyncLogCollectors(form);
  useForceSshForVmServices(form);
  d.usePublishConfigureForm({ form, phase: flow.phase, sdl: liveSdl });

  useEffect(
    function trackConfigurePageViewed() {
      analyticsService.track("configure_page_viewed", { category: "deployments", layout: isTwoPanel ? "two_panel" : "three_pane" });
    },
    [analyticsService, isTwoPanel]
  );

  useEffect(
    function notifyOnImportError() {
      if (!initialState.importError) {
        return;
      }
      enqueueSnackbar(<d.Snackbar title="Couldn't load the deployment" subTitle={initialState.importError} iconVariant="error" />, { variant: "error" });
    },
    [initialState, enqueueSnackbar, d]
  );

  useEffect(
    function revealCarriedInImagesToFix() {
      if (!initialSdl) return;
      const imageFieldsToReveal = initialState.values.services.flatMap((service, index) =>
        service.image || initialState.importError ? [`services.${index}.image` as const] : []
      );
      void form.trigger(imageFieldsToReveal);
    },
    [form, initialSdl, initialState]
  );

  useEffect(
    function syncLiveSdl() {
      const subscription = form.watch(values => setLiveSdl(previous => regenerateSdl(values as SdlBuilderFormValuesType, previous)));
      return function teardownLiveSync() {
        subscription.unsubscribe();
      };
    },
    [form]
  );

  useEffect(
    function debouncePreviewSdl() {
      const timeout = setTimeout(function commitDebouncedSdl() {
        setPreviewSdl(liveSdl);
        if (!isDiscardingRef.current) draft.save(liveSdl, typedDeploymentName, runtimeLimitHours, draftableStartingSdl, placementRegionPicks);
      }, SDL_SYNC_DEBOUNCE_MS);
      return function cancelPreviewDebounce() {
        clearTimeout(timeout);
      };
    },
    [liveSdl, typedDeploymentName, runtimeLimitHours, draftableStartingSdl, placementRegionPicks, draft]
  );

  useEffect(
    function rememberLastSelection() {
      if (selectedServiceId) lastSelectedServiceId.current = selectedServiceId;
      lastSelectedPlacementId.current = selectedPlacement.id;
    },
    [selectedServiceId, selectedPlacement.id]
  );

  useEffect(
    function reselectRemovedService() {
      const subscription = form.watch(values => {
        setSelectedServiceId(previous =>
          nextSelectedServiceId(values as SdlBuilderFormValuesType, previous || lastSelectedServiceId.current, lastSelectedPlacementId.current)
        );
      });
      return function teardownReselect() {
        subscription.unsubscribe();
      };
    },
    [form]
  );

  const placementsWithBids = d.usePlacementsWithBids({ enabled: flow.phase === "quoting", dseq: flow.dseq, sdl: liveSdl, placements });
  const [isReviewOpen, setReviewOpen] = useState(false);
  const reviewOpenedAt = useRef<number | null>(null);
  const allPlacementsHaveBids = placements.length > 0 && placements.every(placement => placementsWithBids.has(placement.id));
  const lastToastedDeployError = useRef(flow.deployError);
  const lastToastedFlowError = useRef<typeof flow.error>(undefined);
  const hasAutoFocusedFirstBids = useRef(false);
  const hasSelectedRecommendedBids = useRef(false);

  useEffect(
    function toastDeployFailure() {
      if (flow.deployError && flow.deployError !== lastToastedDeployError.current) {
        enqueueSnackbar(
          <d.Snackbar
            title="Couldn't deploy"
            subTitle={flow.deployError.message ?? "Something went wrong while deploying. Please try again."}
            iconVariant="error"
          />,
          { variant: "error" }
        );
      }
      lastToastedDeployError.current = flow.deployError;
    },
    [flow.deployError, enqueueSnackbar, d]
  );

  const isRefusedForFunds = flow.phase === "error" && flow.error?.kind === "needs-funds";
  const requestQuotesAgainAfterCredits = useResumeAfterCredits({
    isRefusedForFunds,
    snapshotRequest: () => JSON.stringify([typedDeploymentName, form.getValues()]),
    resume: () => {
      analyticsService.track("add_credits_resumed_deploy", { category: "billing", context: NEEDS_FUNDS_CONTEXT });
      flow.actions.requestQuotesAgain();
    }
  });
  const openAddCredits = d.useAddCredits();
  const { isTrialing } = d.useWallet();
  const deployBalanceUsd = d.useWalletBalance().balance?.totalDeploymentGrantsUSD;
  const minimumDepositUsd = d.useDeploymentFundingConfigQuery().data?.defaultDepositUsd;
  const [fundsRefusal, setFundsRefusal] = useState<FundsRefusal>();
  const refusedForFunds = isRefusedForFunds ? flow.error : undefined;
  const refusal: ShownFundsRefusal | undefined = refusedForFunds && {
    error: refusedForFunds,
    variant: needsFundsVariantOfRefusal(refusedForFunds, { isTrialing, deployBalanceUsd, minimumDepositUsd })
  };
  const heldForCredit =
    refusal && isHeldForTrialCredit({ variant: refusal.variant, shortfall: refusal.error.shortfall, balanceUsd: deployBalanceUsd }) ? refusal : undefined;
  const isRefusalUnedited = fundsRefusal?.error === refusedForFunds && fundsRefusal?.deploymentName === typedDeploymentName;
  const shownFundsRefusal = heldForCredit ?? (isRefusalUnedited ? refusal : undefined);
  const blockedReason = variablesBlockedReason ?? (heldForCredit && HELD_FOR_CREDIT_REASON);

  useEffect(
    function dismissFundsRefusalOnEdit() {
      if (!fundsRefusal) return;
      const subscription = form.watch(() => setFundsRefusal(undefined));
      return function teardownFundsRefusalDismissal() {
        subscription.unsubscribe();
      };
    },
    [form, fundsRefusal]
  );

  useEffect(
    function toastFlowError() {
      if (flow.error && flow.error !== lastToastedFlowError.current) {
        if (flow.error.kind === "needs-funds") {
          setFundsRefusal({ error: flow.error, deploymentName: typedDeploymentName });
          analyticsService.track("configure_needs_funds_shown", {
            category: "deployments",
            variant: needsFundsVariantOfRefusal(flow.error, { isTrialing, deployBalanceUsd, minimumDepositUsd }).name,
            ...shortfallPropertiesOf(flow.error)
          });
        } else if (flow.error.kind === "budget-exceeded") {
          const key = enqueueSnackbar(
            <d.Snackbar
              title="Project budget reached"
              subTitle={
                <d.ProjectBudgetRefusal
                  projectId={flow.error.projectId}
                  organizationRole={organizationRole}
                  projectsEnabled={projectsEnabled}
                  onNavigate={() => closeSnackbar(key)}
                />
              }
              iconVariant="warning"
            />,
            { variant: "warning", autoHideDuration: REFUSAL_TOAST_DURATION_MS }
          );
        } else if (flow.error.kind === "top-up-pending") {
          enqueueSnackbar(<d.Snackbar title="Your balance is being topped up" subTitle={TOP_UP_PENDING_MESSAGE} iconVariant="warning" />, {
            variant: "warning",
            autoHideDuration: REFUSAL_TOAST_DURATION_MS
          });
        } else {
          const { title, fallback } = flowErrorToastCopy(flow.error.kind);
          enqueueSnackbar(<d.Snackbar title={title} subTitle={flow.error.message ?? fallback} iconVariant="error" />, { variant: "error" });
        }
      }
      lastToastedFlowError.current = flow.error;
    },
    [
      flow.error,
      enqueueSnackbar,
      closeSnackbar,
      analyticsService,
      typedDeploymentName,
      organizationRole,
      projectsEnabled,
      isTrialing,
      deployBalanceUsd,
      minimumDepositUsd,
      d
    ]
  );

  function addCreditsForRefusedDeploy({ error, variant }: ShownFundsRefusal) {
    analyticsService.track("configure_needs_funds_add_credits_clicked", {
      category: "billing",
      context: NEEDS_FUNDS_CONTEXT,
      variant: variant.name,
      ...shortfallPropertiesOf(error)
    });
    openAddCreditsToDeploy();
  }

  function openAddCreditsToDeploy() {
    openAddCredits({
      initialTab: "purchase",
      description: "Add credits to your balance to deploy.",
      context: NEEDS_FUNDS_CONTEXT,
      nextStepLabel: "Continue to deploy",
      onCreditsAdded: requestQuotesAgainAfterCredits,
      suggestFirstDeployment: false
    });
  }

  function reportBlockedAttempt() {
    if (variablesBlockedReason || !heldForCredit) {
      revealVariableIssues();
      return;
    }
    analyticsService.track("configure_choose_provider_blocked", { category: "deployments", reasons: [heldForCredit.variant.name] });
    openAddCreditsToDeploy();
  }

  function retryRefusedDeploy({ variant }: ShownFundsRefusal) {
    analyticsService.track("configure_needs_funds_retry_clicked", { category: "deployments", variant: variant.name });
    flow.actions.requestQuotesAgain();
  }

  useEffect(
    /** The two panel workspace explains a request no provider bid on in its marketplace, so only the older layout drops back to editing. */
    function returnOldLayoutToEditingWithoutBids() {
      if (isTwoPanel || !flow.noBidsReceived) return;
      flow.actions.cancelAndEdit();
      enqueueSnackbar(<d.Snackbar title="Couldn't get bids from providers" subTitle={NO_PROVIDERS_MESSAGE} iconVariant="error" />, { variant: "error" });
    },
    [isTwoPanel, flow.noBidsReceived, flow.actions, enqueueSnackbar, d]
  );

  useEffect(
    function dropUnreadableInheritance() {
      if (flow.error?.kind !== "inherited-unreadable") return;
      setInheritedSecrets(null);
      draft.dropInheritance();
    },
    [flow.error, draft]
  );

  useEffect(
    function clearDraftOnceDeployed() {
      if (flow.deploySucceeded) {
        draft.clear();
      }
    },
    [flow.deploySucceeded, draft]
  );

  useEffect(
    function focusFirstBidReadyPlacement() {
      if (flow.phase !== "quoting") {
        hasAutoFocusedFirstBids.current = false;
        return;
      }
      if (hasAutoFocusedFirstBids.current || placementsWithBids.size === 0) return;
      hasAutoFocusedFirstBids.current = true;
      const activePlacementId = selectedPlacement.id;
      if (placementsWithBids.has(activePlacementId) || flow.selections[activePlacementId]) return;
      const targetServiceId = firstBidReadyServiceId(placements, services, flow.selections, placementsWithBids);
      if (targetServiceId) setSelectedServiceId(targetServiceId);
    },
    [flow.phase, flow.selections, placementsWithBids, selectedPlacement.id, placements, services]
  );

  useEffect(
    function selectRecommendedBidsOnce() {
      if (hasSelectedRecommendedBids.current || flow.recommendedBidIds.length === 0) return;
      hasSelectedRecommendedBids.current = true;
      for (const placement of placements) {
        const gseq = getPlacementGseq(liveSdl, placement.name);
        const bidId = flow.recommendedBidIds.find(recommendedBidId => parseBidId(recommendedBidId).gseq === gseq);
        if (bidId) flow.actions.selectProvider(placement.id, bidId);
      }
    },
    [flow.recommendedBidIds, flow.actions, placements, liveSdl]
  );

  /**
   * Records the provider chosen for a placement, then advances: focuses the next placement still missing a
   * selection or, once none is missing, opens the review modal so the user confirms without hunting for the
   * Deploy button. Picking the selected provider again only advances, which reopens a dismissed review.
   */
  function selectProviderAndAdvance(placementId: string, bidId: string) {
    if (flow.selections[placementId] !== bidId) {
      flow.actions.selectProvider(placementId, bidId);
    }
    const selections = { ...flow.selections, [placementId]: bidId };
    const nextServiceId = nextUndoneServiceId(placements, services, selections, placementsWithBids);
    if (nextServiceId) {
      setSelectedServiceId(nextServiceId);
    } else {
      openReview(selections);
    }
  }

  /** Takes `selections` explicitly: the auto-open path fires in the same tick as the final `selectProvider`, before that selection lands in `flow.selections`, so the closure value would undercount by one. */
  function openReview(selections: Record<string, string>) {
    if (variablesBlockedReason) {
      revealVariableIssues();
      return;
    }
    analyticsService.track("review_deploy_opened", {
      category: "deployments",
      dseq: flow.dseq,
      placementCount: placements.length,
      selectionCount: Object.keys(selections).length
    });
    reviewOpenedAt.current = Date.now();
    setReviewOpen(true);
  }

  function closeReview(fundingState: FundingImpactState | null) {
    analyticsService.track("review_deploy_dismissed", {
      category: "deployments",
      dseq: flow.dseq,
      isTrialing,
      fundingState,
      fitsAvailableCredit: fundingState === null ? null : fundingState !== "not-enough-available",
      secondsOpen: reviewOpenedAt.current === null ? null : Math.round((Date.now() - reviewOpenedAt.current) / 1000)
    });
    setReviewOpen(false);
  }

  function deployFormValues() {
    const values = form.getValues();
    if (blockedReasonOf(values, askedValues, { isDeploymentCreated })) {
      revealVariableIssues();
      return;
    }
    const secrets = resolveSdlSecrets(values, { sealSecrets: true });
    flow.actions.deploy(regenerateSdl(values, liveSdl), { secrets: secrets.values, unresolvedSecrets: secrets.unresolved });
  }

  /**
   * Replaces the whole configuration with an imported SDL. Resets the form first (clearing dirty/touched/errors
   * so stale validation can't leak), then explicitly syncs the live SDL and selection; both setters are batched
   * with the reset, so they win over what the watch subscriptions would recompute mid-reset.
   */
  const applyImportedState = useCallback(
    (state: ImportedDeploymentState) => {
      form.reset(state.values);
      setLiveSdl(sdlOfImportedState(state));
      setSelectedServiceId(state.selectedServiceId);
      setImportChanges(state.changes);
    },
    [form]
  );

  const discardDeployment = useCallback(() => {
    isDiscardingRef.current = true;
    analyticsService.track("configure_leave_discarded", { category: "deployments", dseq: flow.dseq });
    flow.actions.discard();
    draft.clear();
  }, [analyticsService, draft, flow.actions, flow.dseq]);

  const resetConfiguration = useCallback(() => {
    analyticsService.track("configure_reset_confirmed", { category: "deployments" });
    applyImportedState(withUnsetYesNoAnswered(getInitialState(startingSdl, intent), askedValues));
  }, [analyticsService, applyImportedState, startingSdl, intent, askedValues]);
  /** Import is only meaningful while the deployment is still editable; export stays available in every phase. */
  const isEditable = flow.phase === "configuring" || flow.phase === "error";
  /** The review stays up, its deploy pending, until the api has the deploy, and comes back once that takes too long, which also keeps Edit and Leave out of reach. */
  const isHandingOffDeploy = flow.phase === "deploying" && (!flow.showsDeployProgress || flow.isDeployTakingLong);
  const variablesCard = templateSource && (
    <TemplateVariablesCard
      askedValues={askedValues}
      template={templateSource.template}
      version={templateSource.version}
      disabled={flow.phase === "creating" || flow.phase === "deploying"}
      isDeploymentCreated={isDeploymentCreated}
      blockedAttempts={blockedVariableAttempts}
    />
  );

  return (
    <d.Layout background="white" disableContainer containerClassName="flex min-h-page-viewport flex-col lg:h-page-viewport">
      <d.NextSeo title="Configure your deployment" />
      <FormProvider {...form}>
        <PlacementManagerProvider onSelectService={setSelectedServiceId}>
          <InheritedSecretsProvider value={inheritedSecrets}>
            <div className="relative flex min-h-0 flex-1 flex-col">
              {importChanges.length > 0 && <d.SdlImportChangesBanner changes={importChanges} onDismiss={() => setImportChanges([])} />}
              <d.ConfigureDeployTargetChip />
              {shownFundsRefusal && (
                <div className="px-4 pt-4 sm:px-6">
                  <d.NeedsFundsAlert
                    variant={shownFundsRefusal.variant}
                    message={shownFundsRefusal.error.message}
                    shortfall={shownFundsRefusal.error.shortfall}
                    onAddCredits={() => addCreditsForRefusedDeploy(shownFundsRefusal)}
                    onTryAgain={
                      canRetryRefusedDeploy({ shortfall: shownFundsRefusal.error.shortfall, balanceUsd: deployBalanceUsd })
                        ? () => retryRefusedDeploy(shownFundsRefusal)
                        : undefined
                    }
                  />
                </div>
              )}
              {isTwoPanel ? (
                <d.ConfigureWorkspace
                  intent={intent}
                  flow={flow}
                  sdl={liveSdl}
                  previewSdl={previewSdl}
                  selectedServiceId={selectedServiceId}
                  selectedPlacement={selectedPlacement}
                  onSelectService={setSelectedServiceId}
                  onSelectProvider={selectProviderAndAdvance}
                  deploymentName={deploymentName}
                  typedDeploymentName={typedDeploymentName}
                  onDeploymentNameChange={setDeploymentName}
                  onDeploy={() => openReview(flow.selections)}
                  allPlacementsHaveBids={allPlacementsHaveBids}
                  onImport={applyImportedState}
                  onReset={resetConfiguration}
                  onDiscard={discardDeployment}
                  editorHeader={variablesCard}
                  blockedReason={blockedReason}
                  onBlockedAttempt={reportBlockedAttempt}
                />
              ) : (
                <>
                  <div className="px-6 pt-6">
                    <d.ConfigureDeploymentBackButton />
                    <div className="mt-2">
                      <d.ConfigureDeploymentHeader
                        flow={flow}
                        sdl={liveSdl}
                        deploymentName={typedDeploymentName}
                        onDeploy={() => openReview(flow.selections)}
                        allPlacementsHaveBids={allPlacementsHaveBids}
                        blockedReason={blockedReason}
                        onBlockedAttempt={reportBlockedAttempt}
                      />
                    </div>
                  </div>
                  <div className="relative mt-6 flex min-h-0 flex-1 overflow-x-auto">
                    <d.ConfigureDeploymentPanes
                      sdl={liveSdl}
                      previewSdl={previewSdl}
                      selectedServiceId={selectedServiceId}
                      selectedPlacementName={selectedPlacement.name}
                      selectedPlacementRegions={selectedPlacement.regions}
                      selectedPlacementId={selectedPlacement.id}
                      onSelectService={setSelectedServiceId}
                      phase={flow.phase}
                      dseq={flow.dseq}
                      selections={flow.selections}
                      onSelectProvider={selectProviderAndAdvance}
                      onCancelAndEdit={flow.actions.cancelAndEdit}
                      pendingClose={flow.pendingClose}
                      onRetryClose={flow.actions.retryClose}
                      deploymentName={deploymentName}
                      onDeploymentNameChange={setDeploymentName}
                      configurationActions={
                        <d.SdlImportExport sdl={liveSdl} deploymentName={deploymentName} canImport={isEditable} onImport={applyImportedState} />
                      }
                      configurationHeader={variablesCard}
                    />
                  </div>
                </>
              )}
              {flow.phase === "deploying" && !isHandingOffDeploy && (
                <d.DeployProgressOverlay
                  providerAddress={firstSelectedProviderAddress(flow.selections)}
                  activePhase={flow.deploySucceeded ? "success" : "preparing"}
                  deploymentName={deploymentName}
                />
              )}
            </div>
            <d.ReviewAndDeployModal
              open={isReviewOpen || isHandingOffDeploy}
              isDeploying={isHandingOffDeploy}
              isDeployTakingLong={flow.isDeployTakingLong}
              dseq={flow.dseq}
              placements={placements}
              selections={flow.selections}
              runtimeLimitHours={runtimeLimitHours}
              onRuntimeLimitHoursChange={setRuntimeLimitHours}
              onBack={closeReview}
              onConfirm={() => {
                analyticsService.track("review_deploy_confirmed", { category: "deployments", dseq: flow.dseq });
                setReviewOpen(false);
                deployFormValues();
              }}
              onRetryDeploy={deployFormValues}
              onBackToBids={flow.actions.refreshQuotes}
            />
          </InheritedSecretsProvider>
        </PlacementManagerProvider>
      </FormProvider>
    </d.Layout>
  );
};

type FundsRefusal = { error: FlowError; deploymentName: string };

type ShownFundsRefusal = { error: FlowError; variant: NeedsFundsVariant };

type DeployFunds = { isTrialing: boolean; deployBalanceUsd?: number; minimumDepositUsd?: number };

/**
 * Title and subtitle-fallback for the flow-error toast. A failed close gets its own copy that reassures the user the
 * stranded deployment is not lost: requesting new bids closes it first, so no manual recovery is needed.
 */
function flowErrorToastCopy(kind: FlowErrorKind | undefined): { title: string; fallback: string } {
  if (kind === "inherited-unreadable") {
    return {
      title: "The previous deployment's secrets can't be reused",
      fallback: "Enter a value for each secret, then request new bids."
    };
  }
  if (kind === "close") {
    return {
      title: "Couldn't close the deployment",
      fallback: "Your previous deployment is still closing. It will be closed automatically when you request new bids."
    };
  }
  return { title: "Couldn't get bids from providers", fallback: "Something went wrong. Please adjust your deployment and try again." };
}

function needsFundsVariantOfRefusal(
  { shortfall, isTrialUnavailable }: FlowError,
  { isTrialing, deployBalanceUsd, minimumDepositUsd }: DeployFunds
): NeedsFundsVariant {
  return needsFundsVariantOf({ isTrialing, isTrialUnavailable, availableAmountUsd: shortfall?.availableAmountUsd ?? deployBalanceUsd, minimumDepositUsd });
}

function shortfallPropertiesOf({ shortfall }: FlowError) {
  return shortfall ? { requiredAmountUsd: shortfall.requiredAmountUsd, availableAmountUsd: shortfall.availableAmountUsd } : {};
}

/** The variables card shows an unset yes/no as No, so the form starts from that No and the SDL carries what the deployer saw. */
function withUnsetYesNoAnswered(state: InitialState, askedValues: TemplateAskedValue[]): InitialState {
  const values = withUnsetYesNoAsNo(state.values, askedValues);
  return values === state.values ? state : { ...state, values, sdl: regenerateSdl(values, state.sdl) };
}

/** A redeploy's draft names the deployment whose stored secrets the create may inherit; the references its SDL carries are the names covered. */
function inheritedSecretsOf(sourceDseq: string | undefined, sdl: string | undefined): InheritedSecrets | null {
  if (!sourceDseq || !sdl) return null;
  return { sourceDseq, names: secretReferenceNamesIn(sdl) };
}

/** The provider chosen for the first placement, focused on the deploy-progress globe while deploying. */
function firstSelectedProviderAddress(selections: Record<string, string>): string | null {
  const first = Object.values(selections)[0];
  return first ? parseBidId(first).provider : null;
}
