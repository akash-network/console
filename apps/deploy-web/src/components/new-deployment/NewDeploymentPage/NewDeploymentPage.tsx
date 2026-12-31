"use client";
import type { FC, ReactNode } from "react";
import { useId, useState } from "react";
import { Skeleton } from "@akashnetwork/ui/components";
import { ArrowLeft, ArrowRight, Container, GitBranch, Terminal } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { GpuQuoteRequestFlow } from "@src/components/gpu-requests/GpuQuoteRequestFlow/GpuQuoteRequestFlow";
import Layout from "@src/components/layout/Layout";
import { DeployTargetChip } from "@src/components/projects/DeployTargetChip/DeployTargetChip";
import { ReservationCapacityCard } from "@src/components/reservations/ReservationCapacityCard";
import { useRequestedReservation, useReservationDeploy } from "@src/components/reservations/ReservationDeployContext";
import { templateFit } from "@src/components/reservations/reservationDeployPreview";
import { describeHardware } from "@src/components/reservations/reservationFormat";
import { ReservationUnavailableNotice } from "@src/components/reservations/ReservationUnavailableNotice";
import { TemplateFitBadge } from "@src/components/reservations/TemplateFitBadge";
import { CustomNextSeo } from "@src/components/shared/CustomNextSeo";
import { TemplateCard } from "@src/components/templates/TemplateCard/TemplateCard";
import { isPopularTemplate, selectPopularTemplates } from "@src/components/templates/templateGalleryModel";
import { useServices } from "@src/context/ServicesProvider";
import { useDeployTarget } from "@src/hooks/useDeployTarget/useDeployTarget";
import { useFlag } from "@src/hooks/useFlag";
import { useTemplates } from "@src/queries/useTemplateQuery";
import { helloWorldTemplate } from "@src/utils/templates";
import { domainName, UrlService } from "@src/utils/urlUtils";
import { AgentModePanel } from "../AgentModePanel/AgentModePanel";
import { ImportSdlButton } from "../ImportSdlButton/ImportSdlButton";
import { LastConfigurationCard } from "../LastConfigurationCard/LastConfigurationCard";
import { LegacyBuilderRedirect } from "../LegacyBuilderRedirect/LegacyBuilderRedirect";
import { ReserveCapacityCard } from "../ReserveCapacityCard/ReserveCapacityCard";
import { StartFromScratchCard } from "../StartFromScratchCard/StartFromScratchCard";
import { ContainerSdlSnippet, GitPushSnippet, SshSessionSnippet } from "../StartFromScratchSnippets/StartFromScratchSnippets";
import { useLastConfiguration } from "../useLastConfiguration/useLastConfiguration";

const POPULAR_TEMPLATE_COUNT = 6;

const CARD_GRID_CLASSES = "grid grid-cols-1 gap-4 sm:grid-cols-2 min-[1100px]:grid-cols-3";

const OVERLINE_CLASSES = "font-mono text-[11px] font-medium uppercase leading-4 tracking-[0.08em] text-muted-foreground";

const SECTION_LINK_CLASSES =
  "inline-flex items-center gap-1.5 whitespace-nowrap text-[12.5px] font-semibold text-muted-foreground transition-colors hover:text-foreground";

export const DEPENDENCIES = {
  useRouter,
  useSearchParams,
  useDeployTarget,
  useTemplates,
  useLastConfiguration,
  Layout,
  CustomNextSeo,
  LegacyBuilderRedirect,
  AgentModePanel,
  ImportSdlButton,
  LastConfigurationCard,
  StartFromScratchCard,
  ReserveCapacityCard,
  ReservationCapacityCard,
  ReservationUnavailableNotice,
  TemplateCard,
  Skeleton,
  DeployTargetChip,
  GpuQuoteRequestFlow,
  useFlag,
  useReservationDeploy,
  useRequestedReservation
};

type Props = { dependencies?: typeof DEPENDENCIES };

/** The `/new-deployment` picker. Every option routes on to Configure, which is the one place a deployment is created. */
export const NewDeploymentPage: FC<Props> = ({ dependencies: d = DEPENDENCIES }) => {
  const { analyticsService } = useServices();
  const router = d.useRouter();
  const { isLoading: isLoadingTemplates, templates } = d.useTemplates();
  const popularTemplates = selectPopularTemplates(templates, POPULAR_TEMPLATE_COUNT);
  const deployTarget = d.useDeployTarget({ requestedProjectId: d.useSearchParams()?.get("projectId") });
  const targetProject = deployTarget.project;
  const lastConfiguration = d.useLastConfiguration();
  const isGitDeploymentsEnabled = d.useFlag("git_deployments");
  const [isRequestingQuote, setIsRequestingQuote] = useState(false);
  const reservationDeploy = d.useReservationDeploy();
  const reservationId = d.useRequestedReservation()?.id;
  const reservedProviders = reservationDeploy?.providers;

  const chooseDeployTarget = (projectId: string) => {
    deployTarget.chooseProject(projectId);
    router.replace(UrlService.newDeployment({ projectId, reservation: reservationId }));
  };

  const startFromOwnContainer = () => {
    analyticsService.track("run_custom_container_btn_clk", "Amplitude");
    router.push(UrlService.configureDeployment({ reservation: reservationId }));
  };

  const startFromLinuxMachine = () => {
    analyticsService.track("launch_container_vm_btn_clk", "Amplitude");
    router.push(UrlService.configureDeployment({ vm: true, reservation: reservationId }));
  };

  const startFromGitRepository = () => {
    router.push(UrlService.importApp({ projectId: targetProject?.id }));
  };

  const startFromScratchCards = (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      {isGitDeploymentsEnabled && !reservationId && (
        <d.StartFromScratchCard
          title="Deploy a Git repository"
          description="Connect a GitHub repository. Console builds it, deploys it, and redeploys on every push."
          previewLabel="git"
          previewIcon={GitBranch}
          preview={<GitPushSnippet />}
          onSelect={startFromGitRepository}
        />
      )}
      <d.StartFromScratchCard
        title="Bring your own container"
        description="Run any Docker image from any registry. Configure ports, variables, and resources."
        previewLabel="deploy.yaml"
        previewIcon={Container}
        preview={<ContainerSdlSnippet />}
        onSelect={startFromOwnContainer}
      />
      <d.StartFromScratchCard
        title="Spin up a Linux machine"
        description="A clean Linux server with SSH access. Choose Ubuntu, CentOS Stream, Debian, or SuSE Leap."
        previewLabel="ssh"
        previewIcon={Terminal}
        preview={<SshSessionSnippet />}
        onSelect={startFromLinuxMachine}
      />
      {isGitDeploymentsEnabled && !reservationDeploy && <d.ReserveCapacityCard onRequestQuote={() => setIsRequestingQuote(true)} />}
    </div>
  );

  return (
    <d.LegacyBuilderRedirect>
      <d.Layout background="dots" isLoading={isLoadingTemplates} disableContainer>
        <d.CustomNextSeo title="New Deployment" url={`${domainName}${UrlService.newDeployment()}`} />

        <div className="container px-4 pb-16 pt-6 sm:px-6 sm:pt-8">
          <Link
            href={targetProject ? UrlService.project(targetProject.id) : UrlService.deploymentList()}
            className="mb-2.5 inline-flex items-center gap-1.5 py-1 text-[13px] text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Back to {targetProject?.name ?? "deployments"}
          </Link>

          <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4 pb-6">
            <div className="min-w-[min(280px,100%)] flex-1">
              <h1 className="text-2xl font-bold leading-9 tracking-[-0.02em] sm:text-[28px]">What do you want to deploy?</h1>
              <p className="mt-1 text-[13px] leading-5 text-muted-foreground">
                {lastConfiguration ? "Redeploy a previous configuration, start from scratch, or pick a template." : "Start from scratch or pick a template."}{" "}
                {reservationDeploy
                  ? "Deploy asks your reservation's provider for a bid, and pays as usual until reservation billing is live."
                  : "Everything is editable in the next step."}
              </p>
              {reservationDeploy && (
                <p className="mt-2 text-[13px] text-muted-foreground">
                  On your <span className="font-semibold text-foreground">{describeHardware(reservationDeploy.reservation)} reservation</span>
                </p>
              )}
              <d.DeployTargetChip target={deployTarget} onChoose={chooseDeployTarget} />
            </div>
            <d.ImportSdlButton configureUrl={reservationId ? draftId => UrlService.configureDeployment({ draftId, reservation: reservationId }) : undefined} />
          </header>

          <d.ReservationUnavailableNotice className="mb-6" />

          <d.AgentModePanel />

          {lastConfiguration && (
            <PageSection title="Pick up where you left off" className="mt-10">
              <div className={CARD_GRID_CLASSES}>
                <d.LastConfigurationCard
                  deployment={lastConfiguration.deployment}
                  definition={lastConfiguration.definition}
                  targetProjectId={targetProject?.id}
                  reservationId={reservationId}
                />
              </div>
            </PageSection>
          )}

          {reservationDeploy ? (
            <div className="mt-10 grid grid-cols-1 gap-x-4 gap-y-10 min-[1100px]:grid-cols-3">
              <PageSection title="Start from scratch" className="min-[1100px]:col-span-2">
                {startFromScratchCards}
              </PageSection>
              <PageSection title="Your reservation" className="flex flex-col">
                <d.ReservationCapacityCard
                  reservationId={reservationDeploy.reservation.id}
                  providers={reservationDeploy.providers}
                  onRequestCapacity={() => setIsRequestingQuote(true)}
                />
              </PageSection>
            </div>
          ) : isGitDeploymentsEnabled ? (
            <PageSection title="Start from scratch" className="mt-10">
              {startFromScratchCards}
            </PageSection>
          ) : (
            <div className="mt-10 grid grid-cols-1 gap-x-4 gap-y-10 min-[1100px]:grid-cols-3">
              <PageSection title="Start from scratch" className="min-[1100px]:col-span-2">
                {startFromScratchCards}
              </PageSection>
              <PageSection title="For enterprises" className="flex flex-col">
                <d.ReserveCapacityCard onRequestQuote={() => setIsRequestingQuote(true)} />
              </PageSection>
            </div>
          )}

          <PageSection
            title="Popular templates"
            className="mt-14"
            actions={
              <>
                <Link
                  href={UrlService.configureDeployment({ templateId: helloWorldTemplate.code, reservation: reservationId })}
                  className={SECTION_LINK_CLASSES}
                >
                  Try hello world
                </Link>
                <Link href={UrlService.templates(null, "", { reservation: reservationId })} className={SECTION_LINK_CLASSES}>
                  View all templates
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </Link>
              </>
            }
          >
            <div className={CARD_GRID_CLASSES}>
              {popularTemplates.map(template => {
                const fit = reservedProviders && templateFit(template.hardware, reservedProviders);
                return (
                  <d.TemplateCard
                    key={template.id}
                    template={template}
                    isPopular={isPopularTemplate(template)}
                    reservationId={reservationId}
                    badge={fit && <TemplateFitBadge fit={fit} />}
                  />
                );
              })}
              {isLoadingTemplates &&
                popularTemplates.length === 0 &&
                Array.from({ length: POPULAR_TEMPLATE_COUNT }, (_, index) => <d.Skeleton key={index} className="h-[118px] rounded-[14px]" />)}
            </div>
          </PageSection>
        </div>
        {isRequestingQuote && <d.GpuQuoteRequestFlow source="reserve_capacity" onClose={() => setIsRequestingQuote(false)} />}
      </d.Layout>
    </d.LegacyBuilderRedirect>
  );
};

const PageSection: FC<{ title: string; actions?: ReactNode; className?: string; children: ReactNode }> = ({ title, actions, className, children }) => {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className={className}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pb-3">
        <h2 id={headingId} className={OVERLINE_CLASSES}>
          {title}
        </h2>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">{actions}</div>
      </div>
      {children}
    </section>
  );
};
