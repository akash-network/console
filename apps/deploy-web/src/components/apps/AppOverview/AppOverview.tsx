"use client";
import { extractApiErrorMessage } from "@akashnetwork/openapi-sdk";
import { Alert, AlertDescription, AlertTitle, Button, LoadingButton, Snackbar } from "@akashnetwork/ui/components";
import { usePopup } from "@akashnetwork/ui/context";
import { Folder, GitBranch, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSnackbar } from "notistack";

import { useAppBuildsQuery, useDeleteAppMutation, useRedeployAppMutation, useRollbackAppMutation } from "@src/queries/useAppsQuery";
import { formatRelativeTime } from "@src/utils/relativeTime";
import { UrlService } from "@src/utils/urlUtils";
import type { App, AppBuild } from "../appBuild/appBuild";
import { canRollBackTo, commitTitleOf, durationSecondsOf, formatDuration, isUnfinishedBuild, shortShaOf, triggerLabelOf } from "../appBuild/appBuild";
import { AppBuildStatus } from "../AppBuildStatus/AppBuildStatus";

export const DEPENDENCIES = {
  useRouter,
  usePopup,
  useSnackbar,
  useAppBuildsQuery,
  useRedeployAppMutation,
  useRollbackAppMutation,
  useDeleteAppMutation
};

const ACCESS_NOTICES: Partial<Record<App["repositoryAccess"], { title: string; text: string }>> = {
  public: {
    title: "This App does not deploy on push",
    text: "It was imported by address, without a connected GitHub account, so Console is not told about new commits. Use Redeploy to build the latest commit."
  },
  disconnected: {
    title: "GitHub access was removed",
    text: "Console can no longer read this repository, so this App stopped deploying. What is running keeps running. Connect the GitHub account again to resume."
  }
};

type Props = { app: App; dependencies?: typeof DEPENDENCIES };

/** What a Git deployment adds to a deployment: the commit production runs, every build so far, and redeploy, rollback and delete. */
export function AppOverview({ app, dependencies: d = DEPENDENCIES }: Props) {
  const router = d.useRouter();
  const { confirm } = d.usePopup();
  const { enqueueSnackbar } = d.useSnackbar();
  const buildsQuery = d.useAppBuildsQuery(app.id);
  const redeploy = d.useRedeployAppMutation();
  const rollback = d.useRollbackAppMutation();
  const deleteApp = d.useDeleteAppMutation();
  const builds = buildsQuery.data ?? [];
  const production = builds.find(build => build.isProduction);
  const notice = ACCESS_NOTICES[app.repositoryAccess];

  const reportFailure = (title: string, error: unknown) =>
    enqueueSnackbar(<Snackbar title={title} subTitle={extractApiErrorMessage(error) ?? undefined} iconVariant="error" />, { variant: "error" });

  const redeployLatestCommit = async () => {
    try {
      const { data: build } = await redeploy.mutateAsync({ id: app.id });
      router.push(UrlService.appDeployment(app.id, build.id));
    } catch (error) {
      reportFailure("Couldn't start the deployment", error);
    }
  };

  const rollBackTo = async (build: AppBuild) => {
    const isConfirmed = await confirm({
      title: "Roll production back?",
      message: `Production will run "${commitTitleOf(build)}" (${shortShaOf(build.commitSha)}) again. Nothing is rebuilt, and the address stays the same.`
    });
    if (!isConfirmed) return;

    try {
      await rollback.mutateAsync({ id: app.id, buildId: build.id });
      enqueueSnackbar(<Snackbar title="Rolling production back" iconVariant="info" />, { variant: "info" });
    } catch (error) {
      reportFailure("Couldn't roll back", error);
    }
  };

  const confirmAndDelete = async () => {
    const isConfirmed = await confirm({
      title: `Delete ${app.name}?`,
      message: "This closes the production deployment and stops any build in progress. The repository is not touched."
    });
    if (!isConfirmed) return;

    try {
      await deleteApp.mutateAsync({ id: app.id });
      enqueueSnackbar(<Snackbar title={`Deleted ${app.name}`} iconVariant="success" />, { variant: "success" });
      router.push(UrlService.deploymentList());
    } catch (error) {
      reportFailure("Couldn't delete the App", error);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {notice && (
        <Alert variant={app.repositoryAccess === "disconnected" ? "destructive" : "default"}>
          <AlertTitle>{notice.title}</AlertTitle>
          <AlertDescription>{notice.text}</AlertDescription>
        </Alert>
      )}

      <section aria-labelledby="production" className="rounded-xl border bg-card p-5">
        <h2 id="production" className="text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">
          Production
        </h2>
        {production ? (
          <dl className="mt-3 grid gap-x-8 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
            <Fact label="Address">
              {app.productionUrl ? (
                <a href={app.productionUrl} target="_blank" rel="noreferrer" className="break-all font-medium hover:underline">
                  {app.productionUrl.replace(/^https?:\/\//, "")}
                </a>
              ) : (
                "Not available"
              )}
            </Fact>
            <Fact label="Status">
              <AppBuildStatus status={production.status} />
            </Fact>
            <Fact label="Commit">
              <span className="block truncate font-medium">{commitTitleOf(production)}</span>
              <span className="font-mono text-xs text-muted-foreground">{shortShaOf(production.commitSha)}</span>
            </Fact>
            <Fact label="Branch">
              <span className="flex items-center gap-1.5">
                <GitBranch className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                {app.productionBranch}
              </span>
              {app.rootDirectory && (
                <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Folder className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate font-mono">{app.rootDirectory}</span>
                </span>
              )}
            </Fact>
          </dl>
        ) : (
          <p className="mt-3 text-sm text-muted-foreground">
            {isUnfinishedBuild(app.latestBuild) ? "The first deployment is on its way." : "Nothing is running yet. Redeploy to try again."}
          </p>
        )}
      </section>

      <section aria-labelledby="builds">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 id="builds" className="text-base font-semibold">
            Builds
          </h2>
          <LoadingButton size="sm" loading={redeploy.isPending} disabled={app.repositoryAccess === "disconnected"} onClick={redeployLatestCommit}>
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
            Redeploy
          </LoadingButton>
        </div>
        <ul className="divide-y rounded-xl border bg-card">
          {builds.map(build => (
            <li key={build.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
              <AppBuildStatus status={build.status} className="w-[104px]" />
              <div className="min-w-0 flex-1 basis-[240px]">
                <Link href={UrlService.appDeployment(app.id, build.id)} className="block truncate text-sm font-medium hover:underline">
                  {commitTitleOf(build)}
                </Link>
                <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                  <span className="font-mono">{shortShaOf(build.commitSha)}</span>
                  <span>{triggerLabelOf(build.trigger)}</span>
                  {build.commitAuthor && <span>by {build.commitAuthor}</span>}
                </p>
              </div>
              {build.isProduction && <span className="rounded-full border px-2 py-0.5 text-xs font-medium">Current</span>}
              <span className="w-[72px] text-right text-xs text-muted-foreground">{formatBuildDuration(build)}</span>
              <span className="w-[96px] text-right text-xs text-muted-foreground">{formatRelativeTime(build.createdAt)}</span>
              <div className="flex w-[104px] justify-end">
                {canRollBackTo(build) && (
                  <Button variant="ghost" size="sm" className="gap-1.5" disabled={rollback.isPending} onClick={() => rollBackTo(build)}>
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    Roll back
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="delete-app" className="flex flex-wrap items-center gap-4 rounded-xl border border-destructive/30 bg-card p-5">
        <div className="mr-auto">
          <h2 id="delete-app" className="text-base font-semibold">
            Delete this App
          </h2>
          <p className="text-sm text-muted-foreground">Closes its production deployment and removes its build history from Console.</p>
        </div>
        <LoadingButton variant="destructive" size="sm" loading={deleteApp.isPending} onClick={confirmAndDelete}>
          <Trash2 className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
          Delete App
        </LoadingButton>
      </section>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-sm">{children}</dd>
    </div>
  );
}

function formatBuildDuration(build: AppBuild): string {
  const seconds = durationSecondsOf(build);

  return seconds === undefined ? "" : formatDuration(seconds);
}
