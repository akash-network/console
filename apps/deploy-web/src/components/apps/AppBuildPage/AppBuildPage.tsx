"use client";
import { useEffect, useState } from "react";
import { Alert, AlertDescription, AlertTitle, buttonVariants } from "@akashnetwork/ui/components";
import { cn } from "@akashnetwork/ui/utils";
import { Check, ExternalLink, GitBranch } from "lucide-react";
import Link from "next/link";
import { NextSeo } from "next-seo";

import Layout from "@src/components/layout/Layout";
import { NotFoundPage } from "@src/components/shared/NotFoundPage/NotFoundPage";
import { ViewPanel } from "@src/components/shared/ViewPanel";
import { useAppBuildQuery, useAppQuery } from "@src/queries/useAppsQuery";
import { UrlService } from "@src/utils/urlUtils";
import type { AppBuildStatus as Status } from "../appBuild/appBuild";
import { commitTitleOf, durationSecondsOf, formatDuration, isUnfinishedBuild, shortShaOf, triggerLabelOf } from "../appBuild/appBuild";
import { AppBuildStatus } from "../AppBuildStatus/AppBuildStatus";
import { AppsPageHeader } from "../AppsPageHeader/AppsPageHeader";

export const DEPENDENCIES = { Layout, NotFoundPage, NextSeo, ViewPanel, useAppQuery, useAppBuildQuery };

const STEPS: ReadonlyArray<{ status: Status; label: string }> = [
  { status: "queued", label: "Queued" },
  { status: "building", label: "Build" },
  { status: "deploying", label: "Deploy" },
  { status: "ready", label: "Ready" }
];

type Props = { appId: string; buildId: string; dependencies?: typeof DEPENDENCIES };

/** One deployment from commit to running: where it stands, what it built from, and the build log as it is written. */
export function AppBuildPage({ appId, buildId, dependencies: d = DEPENDENCIES }: Props) {
  const appQuery = d.useAppQuery(appId);
  const buildQuery = d.useAppBuildQuery(appId, buildId);
  const app = appQuery.data;
  const build = buildQuery.data;
  const [logEnd, setLogEnd] = useState<HTMLDivElement | null>(null);
  const logLength = build?.logs.length ?? 0;

  useEffect(
    function followLog() {
      logEnd?.scrollIntoView({ block: "nearest" });
    },
    [logEnd, logLength]
  );

  if (appQuery.isLoading || buildQuery.isLoading) return <d.Layout background="dots" isLoading disableContainer />;
  if (!app || !build) return <d.NotFoundPage />;

  const reachedStep = STEPS.findIndex(step => step.status === build.status);
  const duration = durationSecondsOf(build);
  const isLive = build.isProduction && !!app.productionUrl;

  return (
    <d.Layout background="dots" disableContainer>
      <d.NextSeo title={`${commitTitleOf(build)} · ${app.name}`} />
      <AppsPageHeader
        title={commitTitleOf(build)}
        crumbs={[{ label: app.name, href: UrlService.app(app.id) }]}
        meta={<AppBuildStatus status={build.status} />}
        actions={
          isLive && (
            <>
              <Link href={UrlService.app(app.id)} className={buttonVariants({ variant: "outline", size: "sm" })}>
                Open deployment
              </Link>
              <a href={app.productionUrl ?? undefined} target="_blank" rel="noreferrer" className={cn(buttonVariants({ size: "sm" }), "gap-1.5")}>
                Visit
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </>
          )
        }
      />

      <div className="container flex flex-col gap-6 p-4 pb-8 sm:p-6">
        <section aria-label="Deployment" className="flex flex-col gap-5 rounded-xl border bg-card p-5">
          <dl className="grid gap-x-8 gap-y-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-xs text-muted-foreground">Commit</dt>
              <dd className="mt-1">
                <span className="font-mono">{shortShaOf(build.commitSha)}</span>
                {build.commitAuthor && <span className="text-muted-foreground"> by {build.commitAuthor}</span>}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Branch</dt>
              <dd className="mt-1 flex items-center gap-1.5">
                <GitBranch className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                {build.branch}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Trigger</dt>
              <dd className="mt-1">{triggerLabelOf(build.trigger)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Duration</dt>
              <dd className="mt-1">{duration === undefined ? "In progress" : formatDuration(duration)}</dd>
            </div>
          </dl>

          {reachedStep >= 0 && (
            <ol aria-label="Progress" className="flex flex-wrap items-center gap-2 text-[13px]">
              {STEPS.map((step, index) => (
                <li
                  key={step.status}
                  aria-current={index === reachedStep ? "step" : undefined}
                  className={cn(
                    "flex items-center gap-1.5 rounded-full border px-3 py-1",
                    index < reachedStep || build.status === "ready" ? "border-green-600/40 text-foreground" : "text-muted-foreground",
                    index === reachedStep && build.status !== "ready" && "border-foreground text-foreground"
                  )}
                >
                  {(index < reachedStep || build.status === "ready") && <Check className="h-3.5 w-3.5 text-green-600" aria-hidden="true" />}
                  {step.label}
                </li>
              ))}
            </ol>
          )}

          {build.error && (
            <Alert variant={build.status === "failed" ? "destructive" : "default"}>
              <AlertTitle>{build.status === "failed" ? "This deployment failed" : "This deployment was cancelled"}</AlertTitle>
              <AlertDescription>{build.error}</AlertDescription>
            </Alert>
          )}
        </section>

        <section aria-labelledby="build-log">
          <h2 id="build-log" className="mb-3 text-base font-semibold">
            Build log
          </h2>
          <d.ViewPanel stickToBottom>
            <div className="h-full overflow-auto rounded-xl border bg-neutral-950 p-4 font-mono text-[12.5px] leading-5 text-neutral-200">
              {build.logs ? (
                <pre className="whitespace-pre-wrap break-words">{build.logs}</pre>
              ) : (
                <p className="text-neutral-400">{emptyLogMessageOf(build)}</p>
              )}
              <div ref={setLogEnd} />
            </div>
          </d.ViewPanel>
        </section>
      </div>
    </d.Layout>
  );
}

function emptyLogMessageOf(build: { status: Status; trigger: string }): string {
  if (build.trigger === "rollback") return "A rollback deploys an image that was already built, so there is nothing to build.";

  return isUnfinishedBuild(build) ? "Waiting for the build to start…" : "This deployment ended before the build wrote anything.";
}
