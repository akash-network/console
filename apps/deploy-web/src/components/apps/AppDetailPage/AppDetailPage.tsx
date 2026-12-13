"use client";
import { useEffect } from "react";
import { buttonVariants, GithubLogo } from "@akashnetwork/ui/components";
import { cn } from "@akashnetwork/ui/utils";
import { ExternalLink } from "lucide-react";
import { useRouter } from "next/navigation";
import { NextSeo } from "next-seo";

import Layout from "@src/components/layout/Layout";
import { NotFoundPage } from "@src/components/shared/NotFoundPage/NotFoundPage";
import { useAppQuery } from "@src/queries/useAppsQuery";
import { UrlService } from "@src/utils/urlUtils";
import { BUILDS_TAB, githubUrlOf } from "../appBuild/appBuild";
import { AppOverview } from "../AppOverview/AppOverview";
import { AppsPageHeader } from "../AppsPageHeader/AppsPageHeader";

export const DEPENDENCIES = { Layout, NotFoundPage, NextSeo, AppOverview, useRouter, useAppQuery };

type Props = { appId: string; dependencies?: typeof DEPENDENCIES };

/** Where a Git deployment lives until it has a deployment of its own: while its first build runs, or when nothing is running. */
export function AppDetailPage({ appId, dependencies: d = DEPENDENCIES }: Props) {
  const router = d.useRouter();
  const appQuery = d.useAppQuery(appId);
  const app = appQuery.data;
  const deploymentId = app?.productionDeploymentId;

  useEffect(
    function openItsDeployment() {
      if (deploymentId) router.replace(UrlService.deploymentDetails(deploymentId, BUILDS_TAB));
    },
    [deploymentId, router]
  );

  if (appQuery.isLoading || deploymentId) return <d.Layout background="dots" isLoading disableContainer />;
  if (!app) return <d.NotFoundPage />;

  return (
    <d.Layout background="dots" disableContainer>
      <d.NextSeo title={app.name} />
      <AppsPageHeader
        title={app.name}
        meta={
          <a
            href={githubUrlOf(app.repository)}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground"
          >
            <GithubLogo className="h-3.5 w-3.5" aria-hidden="true" />
            {app.repository}
          </a>
        }
        actions={
          app.productionUrl && (
            <a href={app.productionUrl} target="_blank" rel="noreferrer" className={cn(buttonVariants({ variant: "outline", size: "sm" }), "gap-1.5")}>
              Visit
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          )
        }
      />

      <div className="container p-4 pb-8 sm:p-6">
        <d.AppOverview app={app} />
      </div>
    </d.Layout>
  );
}
