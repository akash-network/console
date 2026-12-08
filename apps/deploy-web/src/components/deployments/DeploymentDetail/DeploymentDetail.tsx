"use client";
import type { FC } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { extractApiErrorMessage } from "@akashnetwork/openapi-sdk";
import { Button, buttonVariants, Skeleton, Tabs, TabsList, TabsTrigger } from "@akashnetwork/ui/components";
import { cn } from "@akashnetwork/ui/utils";
import { ArrowLeft, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { NextSeo } from "next-seo";

import { BUILDS_TAB } from "@src/components/apps/appBuild/appBuild";
import { AppOverview } from "@src/components/apps/AppOverview/AppOverview";
import { createConfigureDraft } from "@src/components/deployments/ConfigureDeployment/useConfigureDraft/useConfigureDraft";
import { observedDeploymentOutcomeOf, promptableOutcomeOf } from "@src/components/feedback/deploymentOutcome/deploymentOutcome";
import { DeploymentOutcomePrompt } from "@src/components/feedback/DeploymentOutcomePrompt/DeploymentOutcomePrompt";
import { useServices } from "@src/context/ServicesProvider";
import { useWallet } from "@src/context/WalletProvider";
import { useCanManageDeployment } from "@src/hooks/useCanManageDeployment/useCanManageDeployment";
import { useDeploymentApp } from "@src/hooks/useDeploymentApp/useDeploymentApp";
import { isUsableDeploymentDefinition, useDeploymentDefinition } from "@src/hooks/useDeploymentDefinition/useDeploymentDefinition";
import { useDeploymentOutcomes } from "@src/hooks/useDeploymentOutcomes/useDeploymentOutcomes";
import { deploymentLaunchOf, useDeploymentActivity } from "@src/hooks/useDeploymentStatus/useDeploymentStatus";
import { useDeploymentTemplate } from "@src/hooks/useDeploymentTemplate/useDeploymentTemplate";
import { useFlag } from "@src/hooks/useFlag";
import { useLeaseGpus, withLeaseGpus } from "@src/hooks/useLeaseGpus/useLeaseGpus";
import { useOpenDeploymentInItsOrganization } from "@src/hooks/useOpenDeploymentInItsOrganization/useOpenDeploymentInItsOrganization";
import { useProjectsUi } from "@src/hooks/useProjectsUi/useProjectsUi";
import { useRedeploy } from "@src/hooks/useRedeploy/useRedeploy";
import { useSaveAsTemplate } from "@src/hooks/useSaveAsTemplate/useSaveAsTemplate";
import { useDeploymentLocationQuery } from "@src/queries/useDeploymentProjectQueries";
import { useDeploymentDetail } from "@src/queries/useDeploymentQuery";
import { useDeploymentLeaseList } from "@src/queries/useLeaseQuery";
import { useProvidersByAddresses } from "@src/queries/useProvidersQuery";
import { isLeaseLive } from "@src/utils/leaseUtils";
import { UrlService } from "@src/utils/urlUtils";
import Layout from "../../layout/Layout";
import { Title } from "../../shared/Title";
import { DeploymentLeaseShell } from "../DeploymentLeaseShell";
import { DeploymentLogs } from "../DeploymentLogs";
import { ManifestUpdate } from "../ManifestUpdate/ManifestUpdate";
import { ReclamationBanner } from "../ReclamationBanner/ReclamationBanner";
import { DeploymentActivityFeed } from "./DeploymentActivityFeed/DeploymentActivityFeed";
import { DeploymentGettingStarted } from "./DeploymentGettingStarted/DeploymentGettingStarted";
import { DeploymentLaunchState } from "./DeploymentLaunchState/DeploymentLaunchState";
import { DeploymentPlacements } from "./DeploymentPlacements/DeploymentPlacements";
import { DeploymentSettings } from "./DeploymentSettings/DeploymentSettings";
import { DeploymentTemplateGuide } from "./DeploymentTemplateGuide/DeploymentTemplateGuide";
import { DeploymentUpdate } from "./DeploymentUpdate/DeploymentUpdate";
import { DeploymentDetailHeader } from "./DeploymentDetailHeader";
import { PAGE_BAND } from "./pageBand";

export const DEPENDENCIES = {
  useServices,
  useWallet,
  useRouter,
  useSearchParams,
  useRedeploy,
  useSaveAsTemplate,
  useFlag,
  useDeploymentDefinition,
  useDeploymentTemplate,
  useDeploymentApp,
  AppOverview,
  useDeploymentActivity,
  useDeploymentDetail,
  useDeploymentLeaseList,
  useLeaseGpus,
  useProvidersByAddresses,
  useOpenDeploymentInItsOrganization,
  useCanManageDeployment,
  useProjectsUi,
  useDeploymentLocationQuery,
  useDeploymentOutcomes,
  NextSeo,
  Layout,
  ReclamationBanner,
  DeploymentDetailHeader,
  DeploymentGettingStarted,
  DeploymentLaunchState,
  DeploymentPlacements,
  DeploymentActivityFeed,
  DeploymentLogs,
  DeploymentLeaseShell,
  ManifestUpdate,
  DeploymentSettings,
  DeploymentTemplateGuide,
  DeploymentUpdate,
  DeploymentOutcomePrompt,
  // eslint-disable-next-line akash/dependencies-component-or-hook
  createConfigureDraft
};

/** The rule under the tabs is an inset shadow rather than a border, so the active underline can still cover it inside the scrolling strip. */
const TAB_STRIP_FRAME = "border-t shadow-[inset_0_-1px_0_hsl(var(--border))]";

const TAB_STRIP = cn(PAGE_BAND, "flex h-auto justify-start gap-6 overflow-x-auto rounded-none border-0 bg-transparent py-0 scrollbar-none sm:gap-8");

const TABS = ["DETAILS", BUILDS_TAB, "TEMPLATE", "UPDATE", "LOGS", "EVENTS", "SHELL", "ACTIVITY", "SETTINGS"] as const;
type Tab = (typeof TABS)[number];

/** Updating a deployment and opening a shell in it change it, so a caller who only reads this deployment does not get those tabs. */
const READ_ONLY_TABS: readonly Tab[] = TABS.filter(tab => tab !== "UPDATE" && tab !== "SHELL");

const TAB_LABELS: Record<Tab, string> = {
  DETAILS: "Details",
  BUILDS: "Builds",
  TEMPLATE: "Template",
  LOGS: "Logs",
  EVENTS: "Events",
  SHELL: "Shell",
  UPDATE: "Update",
  ACTIVITY: "Activity",
  SETTINGS: "Settings"
};

export interface DeploymentDetailProps {
  dseq: string;
  dependencies?: typeof DEPENDENCIES;
}

export const DeploymentDetail: FC<DeploymentDetailProps> = ({ dseq, dependencies: d = DEPENDENCIES }) => {
  const { analyticsService } = d.useServices();
  const router = d.useRouter();
  const searchParams = d.useSearchParams();
  const { address } = d.useWallet();
  const redeploy = d.useRedeploy();
  const saveAsTemplate = d.useSaveAsTemplate();
  const isTemplateMarketplaceEnabled = d.useFlag("template_marketplace");

  const [selectedTab, setSelectedTab] = useState<Tab>("DETAILS");
  const { canManage, isLoading: isLoadingManagement, isError: isManagementUnreadable, retry: retryManagement } = d.useCanManageDeployment(dseq);
  const { templateId, template } = d.useDeploymentTemplate(dseq);
  const { isEnabled: isProjectsUiEnabled, canChangeDeployments } = d.useProjectsUi();
  const app = d.useDeploymentApp(dseq);
  const tabs = (canManage ? TABS : READ_ONLY_TABS).filter(
    tab => (tab !== "TEMPLATE" || !!template) && (tab !== "ACTIVITY" || isProjectsUiEnabled) && (tab !== BUILDS_TAB || !!app)
  );
  const activeTab = tabs.includes(selectedTab) ? selectedTab : "DETAILS";
  const [editedManifest, setEditedManifest] = useState<string | null>(null);
  const tabStripRef = useRef<HTMLDivElement>(null);

  const { data: deployment, isFetching: isLoadingDeployment, refetch: getDeploymentDetail, error: deploymentError } = d.useDeploymentDetail(address, dseq);
  d.useOpenDeploymentInItsOrganization({ dseq, isMissingHere: !!deploymentError, query: searchParams?.toString() ?? "" });
  const { data: location } = d.useDeploymentLocationQuery(dseq, { enabled: isProjectsUiEnabled });
  const {
    data: chainLeases,
    isLoading: isLoadingLeases,
    refetch: getLeases,
    isSuccess: isLeasesLoaded,
    isError: isLeasesError
  } = d.useDeploymentLeaseList(address, deployment, {
    enabled: deployment?.state === "active",
    refetchOnWindowFocus: false
  });
  /** The chain does not know what is running inside a lease, so what the console read is joined on here once for every view below. */
  const { byLease: leaseGpus, isLoading: isLoadingLeaseGpus } = d.useLeaseGpus(dseq);
  const leases = useMemo(() => withLeaseGpus(chainLeases, leaseGpus), [chainLeases, leaseGpus]);
  const leaseProviderAddresses = useMemo(() => leases?.map(lease => lease.provider) ?? [], [leases]);
  const { data: providers, isFetching: isLoadingProviders } = d.useProvidersByAddresses(leaseProviderAddresses);

  const { leaseCreation, isUpdating, isCreating, isResolving: isResolvingActivity } = d.useDeploymentActivity(dseq);
  const launch = deployment && deploymentLaunchOf({ state: deployment.state, leases, leaseCreation, isUpdating });

  const definition = d.useDeploymentDefinition(dseq, { acceptReferences: true });
  const deploymentManifest = definition.sdl || "";
  const isActive = deployment?.state === "active" && !!leases?.some(isLeaseLive);
  const isAwaitingLease = !!leases && deployment?.state === "active" && leases.length === 0 && !deployment.groups?.some(g => g.state === "paused");
  const isAwaitingCreate = isCreating && !deployment;
  const isDeploymentNotFound = !isAwaitingCreate && !!extractApiErrorMessage(deploymentError)?.includes("Deployment not found") && !isLoadingDeployment;
  const showsPageSkeleton = isAwaitingCreate || (!isDeploymentNotFound && !deploymentError && !isLeasesError && (!deployment || !isLeasesLoaded));
  /** The placement cards read their services off the definition, so rendering them before it lands shows "0 services" and then corrects itself. */
  const showsPlacementsSkeleton = definition.source === "resolving";
  const { outcomes: recordedOutcomes } = d.useDeploymentOutcomes();
  const observedOutcome = deployment && leases ? observedDeploymentOutcomeOf({ createdHeight: deployment.createdAt, leases, launch }) : undefined;
  const promptableOutcome = promptableOutcomeOf(recordedOutcomes[dseq], observedOutcome);

  useEffect(() => {
    if (deployment) {
      getLeases();
    }
  }, [deployment, getLeases]);

  useEffect(
    function redirectWhenInProgressWithoutLease() {
      if (definition.source === "resolving" || !isAwaitingLease || !canManage || isResolvingActivity || leaseCreation) return;

      const draftId = isUsableDeploymentDefinition(definition) ? d.createConfigureDraft(definition.sdl, { name: definition.name }) : undefined;
      router.replace(UrlService.configureDeployment({ dseq, draftId }));
    },
    [isAwaitingLease, canManage, definition.source, definition.sdl, definition.name, dseq, isResolvingActivity, leaseCreation, router, d]
  );

  const tabQuery = searchParams?.get("tab");
  useEffect(() => {
    if (tabQuery && (TABS as readonly string[]).includes(tabQuery)) {
      setSelectedTab(tabQuery as Tab);
    }
  }, [tabQuery]);

  useEffect(
    function revealActiveTab() {
      const tabStrip = tabStripRef.current;
      const activeTrigger = tabStrip?.querySelector("[role=tab][data-state=active]");
      if (tabStrip && activeTrigger) scrollIntoStrip(tabStrip, activeTrigger);
    },
    [activeTab, showsPageSkeleton]
  );

  async function loadDeploymentDetail() {
    if (!isLoadingDeployment) {
      await getDeploymentDetail();
      await getLeases();
    }
  }

  function redeployFromResolvedDefinition() {
    redeploy({ sdl: definition.sdl, name: definition.name, sourceDseq: dseq, projectId: location?.projectId, templateId });
    analyticsService.track("redeploy_btn_clk", "Amplitude");
  }

  function redeployWithNewSecrets() {
    redeploy({ sdl: definition.sdl, name: definition.name, projectId: location?.projectId, templateId });
    analyticsService.track("redeploy_btn_clk", "Amplitude");
  }

  function saveDeploymentAsTemplate() {
    if (!isUsableDeploymentDefinition(definition)) return;
    saveAsTemplate({ sdl: definition.sdl, name: definition.name, projectId: location?.projectId, dseq });
  }

  const manifestUpdate = deployment && (
    <d.ManifestUpdate
      editedManifest={editedManifest as string}
      onManifestChange={setEditedManifest}
      deployment={deployment}
      onRedeploy={isUsableDeploymentDefinition(definition) ? redeployFromResolvedDefinition : undefined}
      closeManifestEditor={() => {
        changeTab("DETAILS");
        loadDeploymentDetail();
      }}
    />
  );

  function changeTab(tab: Tab) {
    setSelectedTab(tab);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", tab);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}`);
    analyticsService.track("navigate_tab", { category: "deployments", label: `Navigate tab ${tab} in deployment detail`, tab });
  }

  return (
    <d.Layout
      isLoading={isLoadingLeases || isLoadingDeployment || isLoadingProviders}
      disableContainer
      containerClassName="flex min-h-page-viewport flex-col pt-4"
    >
      <d.NextSeo title={`Deployment detail #${dseq}`} />

      {isDeploymentNotFound && (
        <div className={cn(PAGE_BAND, "mt-8 text-center")}>
          <Title className="mb-2">404</Title>
          <p>This deployment does not exist or it was created using another wallet.</p>
          <div className="pt-4">
            <Link href={UrlService.home()} className={cn(buttonVariants({ variant: "default", size: "md" }), "inline-flex items-center space-x-2")}>
              <ArrowLeft className="h-5 w-5" />
              <span>Go to homepage</span>
            </Link>
          </div>
        </div>
      )}

      {showsPageSkeleton && <DeploymentDetailSkeleton />}

      <d.DeploymentOutcomePrompt dseq={dseq} outcome={promptableOutcome} deploymentName={definition.name || undefined} />

      {!showsPageSkeleton && deployment && isLeasesLoaded && (
        <>
          <div className={PAGE_BAND}>
            <d.DeploymentDetailHeader deployment={deployment} leases={leases} providers={providers} isLoadingLeaseGpus={isLoadingLeaseGpus} />

            <d.ReclamationBanner leases={leases} dseq={dseq} className="mb-6" />

            {isManagementUnreadable && (
              <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border px-4 py-3">
                <p className="text-sm text-muted-foreground">Couldn&apos;t check whether you can manage this deployment, so its actions are hidden.</p>
                <Button variant="outline" size="sm" onClick={retryManagement}>
                  <RefreshCw className="mr-2 h-4 w-4" />
                  Retry
                </Button>
              </div>
            )}
          </div>

          <Tabs value={activeTab} onValueChange={value => changeTab(value as Tab)} className="flex flex-1 flex-col">
            <div className={TAB_STRIP_FRAME}>
              <TabsList ref={tabStripRef} className={TAB_STRIP}>
                {tabs.map(tab => (
                  <TabsTrigger
                    key={tab}
                    value={tab}
                    className="whitespace-nowrap rounded-none border-b-2 border-transparent bg-transparent px-1 pb-3 pt-3 text-base font-medium text-muted-foreground shadow-none data-[state=active]:border-foreground data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none"
                  >
                    {TAB_LABELS[tab]}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>

            <div className="flex-1 bg-muted py-6">
              <div className={PAGE_BAND}>
                {activeTab === "DETAILS" && launch && (
                  <d.DeploymentLaunchState dseq={dseq} launch={launch} leases={leases ?? []} canManage={canManage} className="mb-6" />
                )}

                {activeTab === "DETAILS" &&
                  (!launch || isActive) &&
                  (showsPlacementsSkeleton || (isAwaitingLease && isLoadingManagement) ? (
                    <Skeleton className="h-64 w-full rounded-xl" data-testid="deployment-placements-skeleton" />
                  ) : isAwaitingLease && !canManage ? (
                    <TabInactiveState label="This deployment is waiting for bids. Only someone who can deploy into its project can accept one." />
                  ) : (
                    <>
                      <d.DeploymentGettingStarted
                        leases={leases || []}
                        providers={providers}
                        deploymentManifest={deploymentManifest}
                        templateGuide={template && { templateName: template.name, open: () => changeTab("TEMPLATE") }}
                      />
                      <d.DeploymentPlacements
                        leases={leases || []}
                        providers={providers}
                        deploymentManifest={deploymentManifest}
                        dseq={dseq}
                        isLoadingLeaseGpus={isLoadingLeaseGpus}
                        onClosed={loadDeploymentDetail}
                      />
                    </>
                  ))}

                {activeTab === BUILDS_TAB && app && <d.AppOverview app={app} />}

                {activeTab === "ACTIVITY" && <d.DeploymentActivityFeed dseq={dseq} />}

                {activeTab === "TEMPLATE" && template && <d.DeploymentTemplateGuide template={template} />}

                {activeTab === "LOGS" && (isActive ? <d.DeploymentLogs leases={leases} selectedLogsMode="logs" /> : <TabInactiveState />)}
                {activeTab === "EVENTS" && (isActive ? <d.DeploymentLogs leases={leases} selectedLogsMode="events" /> : <TabInactiveState />)}
                {activeTab === "SHELL" && (isActive ? <d.DeploymentLeaseShell leases={leases} /> : <TabInactiveState />)}

                {activeTab === "UPDATE" && leases && (
                  <d.DeploymentUpdate
                    deployment={deployment}
                    leases={leases}
                    providers={providers}
                    isLoadingLeaseGpus={isLoadingLeaseGpus}
                    definition={definition}
                    onUpdated={loadDeploymentDetail}
                    onRedeploy={isUsableDeploymentDefinition(definition) ? redeployFromResolvedDefinition : undefined}
                    onRedeployWithNewSecrets={isUsableDeploymentDefinition(definition) ? redeployWithNewSecrets : undefined}
                    onSaveAsTemplate={
                      isTemplateMarketplaceEnabled && canChangeDeployments && isUsableDeploymentDefinition(definition) ? saveDeploymentAsTemplate : undefined
                    }
                    fallback={manifestUpdate}
                  />
                )}

                {activeTab === "SETTINGS" && <d.DeploymentSettings deployment={deployment} leases={leases} onDeploymentChange={loadDeploymentDetail} />}
              </div>
            </div>
          </Tabs>
        </>
      )}
    </d.Layout>
  );
};

/** Centers the tab by scrolling only the strip, because `scrollIntoView` would also scroll the page down to a strip below the fold. */
function scrollIntoStrip(strip: Element, tab: Element) {
  const stripBox = strip.getBoundingClientRect();
  const tabBox = tab.getBoundingClientRect();
  strip.scrollLeft += tabBox.left + tabBox.width / 2 - (stripBox.left + stripBox.width / 2);
}

const TabInactiveState: FC<{ label?: string }> = ({ label = "Available when the deployment is active." }) => (
  <div className="py-12 text-center text-sm text-muted-foreground">{label}</div>
);

/** Lightweight ghost of the detail page — header band, tab strip and one content card — shown while the deployment and its leases resolve. */
const DeploymentDetailSkeleton: FC = () => (
  <div className="flex flex-1 flex-col" data-testid="deployment-detail-skeleton">
    <div className={cn(PAGE_BAND, "flex flex-col gap-6 pb-6 lg:flex-row lg:items-start lg:justify-between")}>
      <div className="space-y-3">
        <Skeleton className="h-5 w-24 rounded-full" />
        <Skeleton className="h-9 w-72" />
        <Skeleton className="h-9 w-80" />
      </div>
      <Skeleton className="h-32 w-full rounded-xl lg:w-96" />
    </div>
    <div className="border-b border-t">
      <div className={cn(PAGE_BAND, "flex gap-8 py-3")}>
        {TABS.map(tab => (
          <Skeleton key={tab} className="h-5 w-14" />
        ))}
      </div>
    </div>
    <div className="flex-1 bg-muted py-6">
      <div className={PAGE_BAND}>
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    </div>
  </div>
);
