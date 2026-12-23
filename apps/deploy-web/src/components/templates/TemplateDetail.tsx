"use client";

import type { FC, MouseEvent } from "react";
import { useId, useMemo } from "react";
import { Avatar, AvatarFallback, AvatarImage, Button, buttonVariants } from "@akashnetwork/ui/components";
import { cn } from "@akashnetwork/ui/utils";
import { ArrowLeft, ArrowRight, GitFork, LayoutTemplate } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { BlockedGpuAlternatives } from "@src/components/deployments/BlockedGpuAlternatives/BlockedGpuAlternatives";
import { SUMMARY_MAX_LENGTH, TITLE_MAX_LENGTH } from "@src/components/deployments/ConfigureDeployment/templateMode/SaveTemplateDialog/SaveTemplateDialog";
import { requestedReservationIdOf } from "@src/components/reservations/ReservationDeployContext";
import { useServices } from "@src/context/ServicesProvider";
import { useWallet } from "@src/context/WalletProvider";
import { useFlag } from "@src/hooks/useFlag";
import { useHasInAppHistory } from "@src/hooks/useHasInAppHistory";
import { useSaveAsTemplate } from "@src/hooks/useSaveAsTemplate/useSaveAsTemplate";
import { useUser } from "@src/hooks/useUser";
import type { ApiTemplate } from "@src/types";
import { UrlService } from "@src/utils/urlUtils";
import Layout from "../layout/Layout";
import { importServices, needsGpu, needsTrialBlockedGpu } from "./TemplateDeploysAs/templateDeploymentSummary";
import { TemplateDeploysAs } from "./TemplateDeploysAs/TemplateDeploysAs";
import { TemplateDocuments } from "./TemplateDocuments/TemplateDocuments";
import { describeAwesomeAkashTemplate } from "./templateEvents/templateEvents";
import { useTrackTemplateEvent } from "./templateEvents/useTrackTemplateEvent";

const OVERLINE_CLASSES = "font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-muted-foreground";
const FORK_CLASSES = "shrink-0 gap-2 rounded-[10px] font-semibold";

export const DEPENDENCIES = {
  useRouter,
  useSearchParams,
  useHasInAppHistory,
  useUser,
  useWallet,
  useFlag,
  useServices,
  useSaveAsTemplate,
  useTrackTemplateEvent,
  Layout,
  TemplateDocuments,
  TemplateDeploysAs,
  BlockedGpuAlternatives
};

export interface TemplateDetailProps {
  template: ApiTemplate;
  dependencies?: typeof DEPENDENCIES;
}

export const TemplateDetail: FC<TemplateDetailProps> = ({ template, dependencies: d = DEPENDENCIES }) => {
  const router = d.useRouter();
  const hasInAppHistory = d.useHasInAppHistory();
  const beforeYouDeployId = useId();
  const { isTrialing } = d.useWallet();
  const isMarketplaceEnabled = d.useFlag("template_marketplace");
  d.useTrackTemplateEvent("template_page_viewed", isMarketplaceEnabled ? describeAwesomeAkashTemplate(template.id) : undefined);
  const { publicConfig } = d.useServices();
  const blockedGpuModels = publicConfig.NEXT_PUBLIC_MANAGED_WALLET_TRIAL_BLOCKED_GPU_MODELS;
  const isTrialGpuDisabled = d.useFlag("trial_gpu_disabled");
  const isGpuBlockedForTrial = useMemo(
    () => (isTrialGpuDisabled ? needsGpu(template.deploy) : needsTrialBlockedGpu(template.deploy, blockedGpuModels)),
    [isTrialGpuDisabled, template.deploy, blockedGpuModels]
  );
  const offersTrialGpuAlternatives = isTrialing && isGpuBlockedForTrial;
  const services = useMemo(() => importServices(template.deploy), [template.deploy]);
  const { user } = d.useUser();
  const requestedReservationId = requestedReservationIdOf(d.useSearchParams());
  const reservation = d.useFlag("reservations") ? requestedReservationId : undefined;
  const deployUrl = UrlService.configureDeployment({ templateId: template.id, reservation });
  const saveAsTemplate = d.useSaveAsTemplate();

  const forkable = isMarketplaceEnabled && template.id && template.deploy ? { id: template.id, sdl: template.deploy } : undefined;

  const returnToPreviousPage = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!hasInAppHistory || isOpeningElsewhere(event)) return;
    event.preventDefault();
    router.back();
  };

  return (
    <d.Layout background="dots" disableContainer>
      <div className="container px-4 pb-16 pt-6 sm:px-6">
        <Link
          href={UrlService.templates()}
          onClick={returnToPreviousPage}
          className="mb-[18px] inline-flex items-center gap-1.5 text-[12.5px] font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="h-[13px] w-[13px]" aria-hidden="true" />
          Back to templates
        </Link>

        <header className="flex flex-wrap items-start gap-x-6 gap-y-4 border-b border-border pb-[22px]">
          <div className="min-w-[min(280px,100%)] flex-1">
            <div className="flex items-center gap-2.5">
              <Avatar className="h-[34px] w-[34px] shrink-0 rounded-[9px] border border-border bg-muted">
                <AvatarImage src={template.logoUrl} alt="" className="object-contain p-1" />
                <AvatarFallback className="rounded-[9px] bg-muted">
                  <LayoutTemplate className="h-[17px] w-[17px]" aria-hidden="true" />
                </AvatarFallback>
              </Avatar>
              <h1 className="min-w-0 break-words text-[26px] font-bold leading-tight tracking-tight">{template.name}</h1>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {forkable &&
              (user?.userId ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    saveAsTemplate({
                      sdl: forkable.sdl,
                      suggestedTitle: template.name?.slice(0, TITLE_MAX_LENGTH),
                      suggestedSummary: template.summary?.slice(0, SUMMARY_MAX_LENGTH)
                    })
                  }
                  className={FORK_CLASSES}
                >
                  <GitFork className="h-4 w-4" aria-hidden="true" />
                  Fork
                </Button>
              ) : (
                <Link
                  href={UrlService.newLogin({ returnTo: UrlService.templateDetails(forkable.id) })}
                  className={cn(buttonVariants({ variant: "outline" }), FORK_CLASSES)}
                >
                  <GitFork className="h-4 w-4" aria-hidden="true" />
                  Fork
                </Link>
              ))}
            <Link
              href={user?.userId ? deployUrl : UrlService.newLogin({ returnTo: deployUrl })}
              className={cn(buttonVariants(), "shrink-0 gap-2 rounded-[10px] font-semibold")}
            >
              Deploy template
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </div>
        </header>

        <div className="mt-[22px] grid items-start gap-5 min-[1080px]:grid-cols-[minmax(0,1fr)_300px]">
          <d.TemplateDocuments template={template} showsSdl className="-mx-4 sm:mx-0" />

          <aside className="flex min-w-0 flex-col gap-3.5">
            {offersTrialGpuAlternatives && (
              <d.BlockedGpuAlternatives
                templateId={template.id}
                placement="template_detail"
                services={services}
                {...(isTrialGpuDisabled ? { isEveryGpuLocked: true } : {})}
              />
            )}
            <d.TemplateDeploysAs sdl={template.deploy} />

            <section aria-labelledby={beforeYouDeployId} className="rounded-[14px] border border-border bg-card px-4 py-3.5 shadow-sm">
              <h2 id={beforeYouDeployId} className={cn(OVERLINE_CLASSES, "pb-2")}>
                Before you deploy
              </h2>
              <p className="text-[12.5px] leading-relaxed text-muted-foreground">
                Deploy template opens Configure with this template&apos;s image, ports and hardware filled in. You can change them there, and nothing runs until
                you pick a provider and deploy.
              </p>
            </section>
          </aside>
        </div>
      </div>
    </d.Layout>
  );
};

/** Modifier clicks ask the browser to open the gallery in a new tab or window, which going back in this one would override. */
function isOpeningElsewhere(event: MouseEvent<HTMLAnchorElement>): boolean {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}
